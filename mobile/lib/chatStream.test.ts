import { describe, expect, it, vi } from 'vitest';

vi.mock('expo/fetch', () => ({ fetch: vi.fn() }));

import {
  ChatStreamBodyUnreadableError,
  ChatStreamHttpError,
  ChatStreamUnavailableError,
  isChatAbortError,
  parseChatStreamEvent,
  parseRecipeRefs,
  streamChatRequest,
} from './chatStream';

function streamingResponse(chunks: string[], status = 200): Response {
  const encoder = new TextEncoder();
  return new Response(new ReadableStream({
    start(controller) {
      chunks.forEach((chunk) => controller.enqueue(encoder.encode(chunk)));
      controller.close();
    },
  }), {
    status,
    headers: { 'Content-Type': 'application/x-ndjson' },
  });
}

describe('chat streaming transport', () => {
  it('parses split NDJSON chunks and reports progressive response text', async () => {
    const onDelta = vi.fn();
    const fetchImpl = vi.fn(async () => streamingResponse([
      '{"type":"delta","text":"Use low',
      ' heat."}\n{"type":"delta","text":" Stir often."}\n',
      '{"type":"done"}\n',
    ]));

    await expect(streamChatRequest({
      url: 'https://api.example.test/api/chat/cooking/stream',
      token: 'session-token',
      payload: { message: 'How should I heat this?' },
      onDelta,
      fetchImpl: fetchImpl as never,
    })).resolves.toEqual({ response: 'Use low heat. Stir often.', recipe_refs: [] });
    expect(onDelta).toHaveBeenNthCalledWith(1, 'Use low heat.', 'Use low heat.');
    expect(onDelta).toHaveBeenNthCalledWith(
      2,
      ' Stir often.',
      'Use low heat. Stir often.',
    );
    expect(fetchImpl).toHaveBeenCalledWith(
      expect.stringContaining('/stream'),
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer session-token' }),
      }),
    );
  });

  it('converts streamed API failures to the existing HTTP error shape', async () => {
    const fetchImpl = vi.fn(async () => streamingResponse([
      '{"type":"error","status":429,"code":"rate_limit","message":"Wait briefly."}\n',
    ]));
    const error = await streamChatRequest({
      url: 'https://api.example.test/api/chat/cooking/stream',
      token: null,
      payload: { message: 'Hello' },
      fetchImpl: fetchImpl as never,
    }).catch((caught) => caught);

    expect(error).toBeInstanceOf(ChatStreamHttpError);
    expect(error.response).toEqual({ status: 429, data: { detail: 'Wait briefly.' } });
  });

  it('uses a distinct error only when the server has no streaming route', async () => {
    const fetchImpl = vi.fn(async () => streamingResponse(['Not found'], 404));
    await expect(streamChatRequest({
      url: 'https://api.example.test/api/chat/cooking/stream',
      token: null,
      payload: { message: 'Hello' },
      fetchImpl: fetchImpl as never,
    })).rejects.toBeInstanceOf(ChatStreamUnavailableError);
  });

  it('keeps server failures distinct from missing streaming routes', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      detail: 'Cooking chat is temporarily unavailable',
    }), {
      status: 503,
      headers: { 'Content-Type': 'application/json' },
    }));

    await expect(streamChatRequest({
      url: 'https://api.example.test/api/chat/cooking/stream',
      token: null,
      payload: { message: 'Hello' },
      fetchImpl: fetchImpl as never,
    })).rejects.toBeInstanceOf(ChatStreamHttpError);
  });

  it('does not classify an accepted response with no readable body as a missing route', async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 200 }));

    await expect(streamChatRequest({
      url: 'https://api.example.test/api/chat/cooking/stream',
      token: null,
      payload: { message: 'Hello' },
      fetchImpl: fetchImpl as never,
    })).rejects.toBeInstanceOf(ChatStreamBodyUnreadableError);
  });

  it('settles a pending body read as cancellation when aborted', async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn(async (_url: string, options?: RequestInit) => (
      new Response(new ReadableStream({
        start(streamController) {
          options?.signal?.addEventListener('abort', () => {
            streamController.error(new DOMException('Aborted', 'AbortError'));
          }, { once: true });
        },
      }), { status: 200 })
    ));
    const request = streamChatRequest({
      url: 'https://api.example.test/api/chat/cooking/stream',
      token: null,
      payload: { message: 'Hello' },
      signal: controller.signal,
      fetchImpl: fetchImpl as never,
    });

    controller.abort();
    const error = await request.catch((caught) => caught);
    expect(isChatAbortError(error, controller.signal)).toBe(true);
  });

  it('rejects malformed events and recognizes explicit cancellation', () => {
    expect(() => parseChatStreamEvent('{"type":"delta","text":4}')).toThrow(
      'invalid streaming response',
    );
    const controller = new AbortController();
    controller.abort();
    expect(isChatAbortError(new Error('request failed'), controller.signal)).toBe(true);
  });
});

describe('library recipe references', () => {
  it('returns refs from the final done event and treats an older server as none', async () => {
    const run = (done: string) => streamChatRequest({
      url: 'https://api.example.test/api/chat/cooking/stream', token: null, payload: { message: 'chicken?' },
      fetchImpl: vi.fn(async () => streamingResponse(['{"type":"delta","text":"Try these."}\n', `${done}\n`])) as never,
    });
    await expect(run('{"type":"done","recipe_refs":[{"id":"r1","title":"Chicken Adobo","image_url":"https://img.test/a.jpg"},{"id":"r2","title":"Kelaguen","image_url":null}]}'))
      .resolves.toEqual({ response: 'Try these.', recipe_refs: [
        { id: 'r1', title: 'Chicken Adobo', image_url: 'https://img.test/a.jpg' },
        { id: 'r2', title: 'Kelaguen', image_url: null },
      ] });
    await expect(run('{"type":"done"}')).resolves.toEqual({ response: 'Try these.', recipe_refs: [] });
  });

  it('drops malformed and duplicate refs instead of failing the answer', () => {
    expect(parseRecipeRefs(undefined)).toEqual([]);
    expect(parseRecipeRefs('nope')).toEqual([]);
    expect(parseRecipeRefs([{ id: 'a', title: ' Soup ' }, { id: 'a', title: 'Again' }, { id: '', title: 'x' }, { id: 'b' }, null, { id: 'c', title: 'Rice', image_url: 5 }]))
      .toEqual([{ id: 'a', title: 'Soup', image_url: null }, { id: 'c', title: 'Rice', image_url: null }]);
  });
});

it.each(['success', 'unauthorized', 'null token'] as const)('handles chat refresh with %s', async (outcome) => {
  const first = new Response('{"detail":"Original 401"}', { status: 401 });
  const cancel = vi.spyOn(first.body!, 'cancel');
  const read = vi.spyOn(first, 'json');
  const getReader = vi.spyOn(first.body!, 'getReader');
  const fetchImpl = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce(
    outcome === 'success'
      ? streamingResponse(['{"type":"delta","text":"Ready."}\n{"type":"done"}\n'])
      : Response.json({ detail: 'Refreshed 401' }, { status: 401 }),
  );
  const refreshToken = vi.fn(async () => outcome === 'null token' ? null : 'fresh');
  const request = streamChatRequest({
    url: 'https://api.example.test/api/chat/cooking/stream',
    token: 'cached',
    payload: { message: 'Question' },
    fetchImpl,
    refreshToken,
  });
  if (outcome === 'success') await expect(request).resolves.toMatchObject({ response: 'Ready.' });
  else await expect(request).rejects.toMatchObject({
    response: { status: 401 },
    message: outcome === 'unauthorized' ? 'Refreshed 401' : 'Original 401',
  });
  expect(refreshToken).toHaveBeenCalledOnce();
  if (outcome === 'null token') {
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(cancel).not.toHaveBeenCalled();
  } else {
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(fetchImpl.mock.calls[1][1].headers.Authorization).toBe('Bearer fresh');
    expect(cancel).toHaveBeenCalledOnce();
    expect(read).not.toHaveBeenCalled();
    expect(getReader).not.toHaveBeenCalled();
  }
});

it('propagates a refresh guard error without wrapping it as a network failure', async () => {
  const error = new Error('Authentication changed; reopen this recipe.');
  const fetchImpl = vi.fn().mockResolvedValue(new Response(null, { status: 401 }));
  await expect(streamChatRequest({
    url: 'https://api.example.test/api/chat/cooking/stream',
    token: 'cached',
    payload: { message: 'Question' },
    fetchImpl,
    refreshToken: vi.fn().mockRejectedValue(error),
  })).rejects.toBe(error);
  expect(fetchImpl).toHaveBeenCalledOnce();
});
