import { expect, it, vi } from 'vitest';
import { readImageReference } from '../../lib/telegram/image-reference';
import { chatGptFileUrl, downloadBytes, FILE_CHUNK_BYTES, readFileChunk } from '../../lib/telegram/media';
import { normalize, payloadSchema, updatedPayloadSchema } from '../../lib/telegram/normalize';
import { TelegramService } from '../../lib/telegram/service';
import { env, update } from '../support/fixtures';

const config = env({} as D1Database);
const original = update();
const { text: _text, ...envelope } = original.message;
const photo = { file_id: 'photo_file', width: 640, height: 480 };

it('keeps the selected reply quote and drops unsupported quote entities', () => {
  const quote = { text: 'Selected', position: 5, is_manual: true, entities: [
    { type: 'bold', offset: 0, length: 8 }, { type: 'url', offset: 0, length: 8 },
  ] };
  const event = normalize({ ...original, message: { ...original.message, reply_to_message: { message_id: 17 }, quote } }, config)!;
  expect(payloadSchema.parse(event.data)).toMatchObject({
    reply_to_message_id: 17, quote: { ...quote, entities: [quote.entities[0]] },
  });
  expect(normalize({ ...original, message: { ...original.message, quote } }, config)?.data.quote).toBeUndefined();
});

it('exposes an owner photo without a caption using a signed reference to a size within budget', () => {
  const now = Date.now();
  const message = { ...envelope, photo: [
    { ...photo, file_id: 'oversize', width: 1280, file_size: 3 * 1024 * 1024 },
    { ...photo, file_id: 'thumbnail', width: 90, height: 90 },
    photo,
  ] };
  const event = normalize({ ...original, message }, config, now)!;
  expect(payloadSchema.parse(event.data).text).toBe('');
  const reference = event.data.image!.image_reference;
  expect(readImageReference(config, 'owner', reference, now)).toBe('photo_file');
  for (const [principal, value, time] of [
    ['stranger', reference, now], ['owner', reference+'.extra', now],
    ['owner', reference, now+86400000],
  ] as const) {
    expect(() => readImageReference(config, principal, value, time)).toThrow('invalid_image_reference');
  }
  expect(normalize({ ...original, message: { ...message, from: { id: 765, is_bot: false } } }, config)).toBeNull();
  expect(normalize({ ...original, message: { ...message, chat: { id: 456, type: 'group' } } }, config)).toBeNull();
  expect(normalize({ ...original, message: { ...message, is_topic_message: true } }, config)).toBeNull();
});

it('accepts edited image documents and offers other documents through the file tool', () => {
  const message = { ...envelope, edit_date: 1794000010, caption: 'Synthetic caption',
    document: { file_id: 'document_file', mime_type: 'image/png' } };
  const event = normalize({ update_id: 11, edited_message: message }, config)!;
  expect(updatedPayloadSchema.parse(event.data)).toMatchObject({ text: 'Synthetic caption', image: expect.any(Object) });
  const file=normalize({ ...original, message: { ...message, document: { ...message.document, mime_type: 'application/pdf' } } }, config)!;
  expect(file.data.image).toBeUndefined();
  expect(file.data.file).toMatchObject({mime_type:'application/pdf',file_reference:expect.any(String)});
});

it('rejects unauthorized image references and arbitrary file URLs before network access', async () => {
  const transport = vi.fn();
  const telegram = new TelegramService(config, Infinity, transport);
  await expect(telegram.readImage({ image_reference: 'forged' }, 'owner')).rejects.toThrow('invalid_image_reference');
  for (const download_url of ['http://files.oaiusercontent.com/example', 'https://files.oaiusercontent.com.example.com/a',
    'https://127.0.0.1/a', 'https://test@files.oaiusercontent.com/a', 'https://files.oaiusercontent.com:8443/a']) {
    await expect(telegram.sendMedia({ file: { download_url, file_id: 'file_example' } }, 'owner', 'document'))
      .rejects.toThrow('file_origin_not_allowed');
  }
  expect(transport).not.toHaveBeenCalled();
  expect(chatGptFileUrl('https://files.oaiusercontent.com/a?signature=demo'))
    .toBe('https://files.oaiusercontent.com/a?signature=demo');
});

it('bounds streamed bytes and rejects redirects even with a custom transport', async () => {
  const url = 'https://files.oaiusercontent.com/a';
  const transport = vi.fn(async () => new Response(new Uint8Array(5)));
  await expect(downloadBytes(url, 4, transport, Infinity)).rejects.toThrow('file_too_large');
  expect(transport).toHaveBeenCalledWith(url, expect.objectContaining({ redirect: 'manual', cache: 'no-store' }));
  await expect(downloadBytes(url, 4, async () => Response.redirect('https://example.com'), Infinity))
    .rejects.toThrow('file_download_failed');
});

it('reads large attachments in exact consecutive chunks without accumulating the file', async () => {
  const source = new Uint8Array(FILE_CHUNK_BYTES + 2).fill(5);
  source.set([7, 9], FILE_CHUNK_BYTES);
  const first = await readFileChunk(new Response(source), 0);
  expect(first.bytes.length).toBe(FILE_CHUNK_BYTES);
  expect(first.next).toBe(FILE_CHUNK_BYTES);
  const final = await readFileChunk(new Response(source), first.next!);
  expect([...final.bytes]).toEqual([7, 9]);
  expect(final.next).toBeNull();
});
