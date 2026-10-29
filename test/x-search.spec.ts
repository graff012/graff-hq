import {
  citedXPosts,
  XSearchAdapter,
  type XSearchBudget,
  type XSearchOptions,
} from '../src/research/x-search.js';

function responseWithCitation(link = 'https://x.com/ai/status/123456') {
  const citation = `[[1]](${link})`;
  const prefix = '😃 Source: ';
  const start = [...prefix].length;
  return {
    status: 'completed',
    usage: { cost_in_usd_ticks: 123456 },
    citations: [link],
    output: [
      {
        type: 'message',
        content: [
          {
            type: 'output_text',
            text: prefix + citation,
            annotations: [
              {
                type: 'url_citation',
                url: link,
                start_index: start,
                end_index: start + [...citation].length,
              },
            ],
          },
        ],
      },
    ],
  };
}

describe('X search source grounding', () => {
  test('accepts provider-cited post links with codepoint offsets', () => {
    expect(citedXPosts(responseWithCitation())).toEqual([
      'https://x.com/ai/status/123456',
    ]);
  });
  test('rejects uncited generated links, unrelated URLs, invalid offsets and missing search provenance', () => {
    const valid = responseWithCitation();
    expect(citedXPosts({ ...valid, citations: [] })).toEqual([]);
    expect(
      citedXPosts(
        responseWithCitation('https://evil.example/ai/status/123456'),
      ),
    ).toEqual([]);
    expect(citedXPosts(responseWithCitation('https://x.com/ai'))).toEqual([]);
    const bad = responseWithCitation();
    bad.output[0]!.content[0]!.annotations[0]!.start_index = 0;
    expect(citedXPosts(bad)).toEqual([]);
  });
});

describe('X search adapter cost and privacy boundaries', () => {
  function setup(body: unknown = responseWithCitation()) {
    const events: string[] = [];
    let capturedUrl = '';
    let captured: RequestInit | undefined;
    const budget: XSearchBudget = {
      reserve: async (_id, amount, provider, model) => {
        events.push(`reserve:${amount}:${provider}:${model}`);
        return 'reservation';
      },
      settle: async (_id, ticks) => {
        events.push(`settle:${ticks}`);
      },
      uncertain: async () => {
        events.push('uncertain');
      },
    };
    const options: XSearchOptions = {
      enabled: true,
      apiKey: 'test-key',
      reservationUsd: 1,
      authorizeOwner: async () => {
        events.push('auth');
      },
      budget,
      fetcher: async (url, init) => {
        events.push('fetch');
        capturedUrl = String(url);
        captured = init;
        return new Response(JSON.stringify(body), { status: 200 });
      },
    };
    return {
      options,
      events,
      capture: () => ({ url: capturedUrl, init: captured }),
    };
  }
  test('requires opt-in, authorization, and budget before any network request', async () => {
    const { options, events, capture } = setup();
    options.enabled = false;
    await expect(
      new XSearchAdapter(options).search({
        ownerId: 'owner',
        requestId: 'r1',
        topic: 'AI updates',
      }),
    ).rejects.toThrow('X_SEARCH_DISABLED');
    expect(events).toEqual([]);
    options.enabled = true;
    const result = await new XSearchAdapter(options).search({
      ownerId: 'owner',
      requestId: 'r1',
      topic: 'AI updates',
    });
    expect(events).toEqual([
      'auth',
      'reserve:1:xai:grok-4.7',
      'auth',
      'fetch',
      'settle:123456',
      'auth',
    ]);
    expect(result).toEqual({
      topic: 'AI updates',
      citations: ['https://x.com/ai/status/123456'],
      costTicks: 123456,
    });
    const captured = capture();
    expect(captured.url).toBe('https://api.x.ai/v1/responses');
    expect(captured.init?.redirect).toBe('error');
    const body = JSON.parse(captured.init?.body as string) as Record<
      string,
      unknown
    >;
    expect(body.store).toBe(false);
    expect(body.max_turns).toBe(1);
    expect(body.max_output_tokens).toBe(512);
    expect(body.parallel_tool_calls).toBe(false);
    expect(body.tools).toEqual([
      expect.objectContaining({
        type: 'x_search',
        enable_image_understanding: false,
        enable_video_understanding: false,
      }),
    ]);
  });
  test('preserves an uncertain reservation after missing usage or provider failure', async () => {
    const { options, events } = setup({ ...responseWithCitation(), usage: {} });
    await expect(
      new XSearchAdapter(options).search({
        ownerId: 'owner',
        requestId: 'r1',
        topic: 'AI',
      }),
    ).rejects.toThrow('X_SEARCH_UNAVAILABLE');
    expect(events.at(-1)).toBe('uncertain');
    options.fetcher = async () => {
      throw new Error('Sensitive provider response');
    };
    await expect(
      new XSearchAdapter(options).search({
        ownerId: 'owner',
        requestId: 'r2',
        topic: 'AI',
      }),
    ).rejects.toThrow('X_SEARCH_UNAVAILABLE');
    expect(events.at(-1)).toBe('uncertain');
  });
  test('settles actual charged ticks, even if they exceed the estimate, and rejects incomplete output', async () => {
    const { options, events } = setup({
      ...responseWithCitation(),
      status: 'incomplete',
      usage: { cost_in_usd_ticks: 20000000000 },
    });
    await expect(
      new XSearchAdapter(options).search({
        ownerId: 'owner',
        requestId: 'r1',
        topic: 'AI',
      }),
    ).rejects.toThrow('X_SEARCH_UNAVAILABLE');
    expect(events.at(-1)).toBe('settle:20000000000');
    expect(events).not.toContain('uncertain');
  });
  test('never requests when authorization or reservation rejects', async () => {
    const { options, events } = setup();
    options.authorizeOwner = async () => {
      throw new Error('forbidden');
    };
    await expect(
      new XSearchAdapter(options).search({
        ownerId: 'owner',
        requestId: 'r1',
        topic: 'AI',
      }),
    ).rejects.toThrow('forbidden');
    expect(events).toEqual([]);
    options.authorizeOwner = async () => {};
    options.budget.reserve = async () => {
      throw new Error('budget');
    };
    await expect(
      new XSearchAdapter(options).search({
        ownerId: 'owner',
        requestId: 'r1',
        topic: 'AI',
      }),
    ).rejects.toThrow('budget');
    expect(events).toEqual([]);
  });
});
