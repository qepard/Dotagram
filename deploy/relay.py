import http.client
import json
import os
from pathlib import Path
import re
import sys
import time


STATE = Path("/var/lib/dotagram-relay")
MESSAGE_TYPES = ("message", "edited_message")
UPDATE_TYPES = (*MESSAGE_TYPES, "message_reaction", "callback_query")
NONCE = re.compile(r"dotagram-verify-[0-9a-f]{32}")


class RequestError(Exception):
    pass


def request(host, path, body, headers, timeout):
    connection = http.client.HTTPSConnection(host, timeout=timeout)
    try:
        connection.request("POST", path, json.dumps(body), {
            "Content-Type": "application/json", **headers,
        })
        response = connection.getresponse()
        if response.status != 200:
            raise RequestError(f"{host}: HTTP {response.status}")
        payload = response.read(1024 * 1024 + 1)
        if len(payload) > 1024 * 1024:
            raise RequestError(f"{host}: response too large")
        return payload
    except (OSError, http.client.HTTPException):
        raise RequestError(f"{host}: connection failed") from None
    finally:
        connection.close()


def telegram(config, method, **body):
    response = request(
        "api.telegram.org", f"/bot{config['telegram_token']}/{method}", body, {}, 40
    )
    try:
        data = json.loads(response)
        if data.get("ok"):
            return data["result"]
    except (ValueError, KeyError, AttributeError):
        pass
    raise RequestError(f"Telegram {method} failed")


def forward(config, update):
    request(config["site_host"], "/telegram/webhook", update, {
        "OAI-Sites-Authorization": f"Bearer {config['site_token']}",
        "X-Telegram-Bot-Api-Secret-Token": config["webhook_secret"],
    }, 15)


def is_owner_message(update, config):
    owner_id = config["owner_user_id"]
    bot_id = config["bot_id"]
    topic_chat_id = config.get("topic_chat_id")
    usage_topic_id = config.get("usage_topic_id")
    callback = update.get("callback_query")
    if callback:
        message = callback.get("message", {})
        chat = message.get("chat", {})
        actor = callback.get("from", {})
        sender = message.get("from", {})
        return (
            chat.get("type") == "private"
            and chat.get("id") == actor.get("id") == owner_id
            and actor.get("is_bot") is False
            and sender.get("id") == bot_id
            and sender.get("is_bot") is True
            and callback.get("data", "").startswith("retry:")
        )
    reaction = update.get("message_reaction")
    if reaction:
        chat = reaction.get("chat", {})
        actor = reaction.get("user", {})
        return (
            chat.get("type") == "private"
            and chat.get("id") == actor.get("id") == owner_id
            and actor.get("is_bot") is False
            and "actor_chat" not in reaction
        )
    for kind in MESSAGE_TYPES:
        if kind not in update:
            continue
        message = update[kind]
        chat = message.get("chat", {})
        sender = message.get("from", {})
        text = message.get("text")
        document = message.get("document") or {}
        private = chat.get("type") == "private" and chat.get("id") == owner_id
        forum_topic = (
            topic_chat_id is not None
            and chat.get("id") == topic_chat_id
            and chat.get("type") == "supergroup"
            and chat.get("is_forum") is True
            and (
                message.get("is_topic_message") is not True
                or isinstance(message.get("message_thread_id"), int)
                and message["message_thread_id"] > 0
            )
        )
        topic_id = message.get("message_thread_id") if message.get("is_topic_message") is True else 1
        if forum_topic and usage_topic_id is not None and topic_id == usage_topic_id:
            return (
                kind == "message"
                and sender.get("id") == owner_id
                and sender.get("is_bot") is False
                and "sender_chat" not in message
                and "business_connection_id" not in message
                and "sender_business_bot" not in message
            )
        supported_content = (
            (bool(text) and not NONCE.fullmatch(text))
            or bool(message.get("photo"))
            or bool(document.get("file_id"))
        )
        return (
            (private or forum_topic)
            and sender.get("id") == owner_id
            and sender.get("is_bot") is False
            and supported_content
        )
    return False


def preflight(config):
    if telegram(config, "getMe").get("id") != config["bot_id"]:
        raise RequestError("Unexpected Telegram bot")
    if telegram(config, "getWebhookInfo").get("url"):
        raise RequestError("Telegram already has a webhook")
    topic_chat_id = config.get("topic_chat_id")
    if topic_chat_id is not None:
        chat = telegram(config, "getChat", chat_id=topic_chat_id)
        if chat.get("id") != topic_chat_id or chat.get("type") != "supergroup" or not chat.get("is_forum"):
            raise RequestError("Telegram forum configuration did not match")
    forward(config, {"update_id": 1})


def run(config):
    offset_path = STATE / "offset"
    offset = int(offset_path.read_text()) if offset_path.exists() else None
    delay = 2
    while True:
        try:
            params = {"timeout": 25, "limit": 20, "allowed_updates": UPDATE_TYPES}
            if offset is not None:
                params["offset"] = offset
            for update in telegram(config, "getUpdates", **params):
                if is_owner_message(update, config):
                    forward(config, update)
                next_offset = update["update_id"] + 1
                temporary = offset_path.with_suffix(".tmp")
                temporary.write_text(str(next_offset))
                temporary.replace(offset_path)
                offset = next_offset
            delay = 2
        except RequestError as error:
            print(error, flush=True)
            time.sleep(delay)
            delay = min(delay * 2, 60)


if __name__ == "__main__":
    checking = sys.argv[1:] == ["--check"]
    config = json.load(sys.stdin) if checking else json.loads(
        (Path(os.environ["CREDENTIALS_DIRECTORY"]) / "relay").read_text()
    )
    try:
        preflight(config)
    except RequestError as error:
        raise SystemExit(str(error)) from None
    print("Telegram bot and private Site ingress verified", flush=True)
    if not checking:
        run(config)
