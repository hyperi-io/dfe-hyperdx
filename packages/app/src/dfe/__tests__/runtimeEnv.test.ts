/**
 * The DFE console settings are read at run time from `window.__ENV`, which the
 * container writes from its environment. A read through `process.env` is fixed
 * when the image is built, so a deployment can't change it.
 */
const load = <T extends object>(path: string): T => {
  let loaded: T | undefined;
  jest.isolateModules(() => {
    loaded = jest.requireActual<T>(path);
  });
  if (loaded === undefined) throw new Error(`${path} did not load`);
  return loaded;
};

afterEach(() => {
  Reflect.deleteProperty(window, '__ENV');
});

const set = (values: Record<string, string>) =>
  Object.assign(window, { __ENV: values });

it('opens on the sources a deployment names', () => {
  set({
    NEXT_PUBLIC_DFE_DEFAULT_SOURCE: 'mine',
    NEXT_PUBLIC_DFE_EMBED_DEFAULT_SOURCE: 'ours',
  });

  const { dfePreferredSourceId } = load<typeof import('@/dfe/defaultSource')>(
    '@/dfe/defaultSource',
  );
  const sources = [
    { id: '1', name: 'mine' },
    { id: '2', name: 'ours' },
  ];

  expect(dfePreferredSourceId(sources, false)).toBe('1');
  expect(dfePreferredSourceId(sources, true)).toBe('2');
});

it('shows the chart assistant where a deployment turns it on', () => {
  set({ NEXT_PUBLIC_DFE_CHART_AI_ASSISTANT: 'true' });

  const features = load<typeof import('@/dfe/embedFeatures')>(
    '@/dfe/embedFeatures',
  );

  expect(features.DFE_CHART_AI_ASSISTANT_ENABLED).toBe(true);
});
