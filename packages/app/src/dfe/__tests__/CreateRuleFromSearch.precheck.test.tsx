/**
 * The engine is asked whether the search makes a valid rule before Create Rule
 * can be pressed, through the route that writes nothing. A refusal turns the
 * button off and is explained when asked, any other answer leaves the button on,
 * and the create route is called only by a click on Create Rule.
 */
import {
  ChartConfig,
  ChartConfigWithDateRange,
} from '@hyperdx/common-utils/dist/types';
import { MantineProvider } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent, { UserEvent } from '@testing-library/user-event';

import { CreateRuleFromSearch } from '@/dfe/components/CreateRuleFromSearch';
import { resetReadOnlyAnswer } from '@/dfe/readOnlySession';

jest.mock('@/api', () => ({ hdxServer: jest.fn() }));
jest.mock('@mantine/notifications', () => ({
  notifications: { show: jest.fn(), hide: jest.fn() },
}));
jest.mock('@/config', () => ({ DFE_UI_BASE_URL: 'http://dfe-ui.test' }));
const hdxServerMock: jest.Mock = jest.requireMock('@/api').hdxServer;
const CONFIG: ChartConfig = {
  source: 's1',
  select: '_timestamp,_json',
  where: "ServiceName = 'api'",
  from: { databaseName: 'default', tableName: 'logs' },
  connection: 'c1',
  timestampValueExpression: '_timestamp',
};

const refusedWith = (status: number, body: unknown) => {
  // The shape of a ky HTTPError, which the code reads without its class.
  const response = {
    status,
    // An Error is a body that is not JSON.
    clone: () => ({
      json: () =>
        body instanceof Error ? Promise.reject(body) : Promise.resolve(body),
    }),
  };
  return Object.assign(new Error('http error'), { response });
};

/** Route each call by its path, as the page's server would. */
function engineAnswers(
  validate: () => Promise<unknown>,
  session: () => Promise<unknown> = () => Promise.resolve({ readOnly: false }),
  create: () => Promise<unknown> = () => Promise.resolve({}),
) {
  hdxServerMock.mockImplementation((path: string) => {
    if (path === 'dfe/session') {
      return { json: session };
    }
    if (path === 'dfe/export-sql') {
      return { json: () => Promise.resolve({ rawSql: 'SELECT 1' }) };
    }
    const answer = path === 'dfe/validate-rule' ? validate() : create();
    answer.catch(() => undefined);
    return { json: () => answer };
  });
}

const renderButton = () =>
  render(
    <MantineProvider>
      <CreateRuleFromSearch chartConfig={CONFIG} sourceId="s1" />
    </MantineProvider>,
  );

const callsTo = (route: string) =>
  hdxServerMock.mock.calls.filter(([path]) => path === route);
const validateCalls = () => callsTo('dfe/validate-rule');
const createCalls = () => callsTo('dfe/create-rule');

beforeEach(() => {
  resetReadOnlyAnswer();
  hdxServerMock.mockReset();
});

describe('Create Rule pre-check', () => {
  it('asks the validate route and enables Create for a valid search', async () => {
    engineAnswers(() => Promise.resolve({ valid: true }));

    renderButton();

    const button = screen.getByTestId('create-rule-from-search-button');
    await waitFor(() => expect(validateCalls()).toHaveLength(1));
    await waitFor(() => expect(button).toBeEnabled());
    expect(createCalls()).toHaveLength(0);
    expect(screen.queryByTestId('create-rule-precheck')).toBeNull();
  });

  it('asks nothing before the session answers, or after it says read-only', async () => {
    jest.useFakeTimers();
    try {
      let answerSession: (body: unknown) => void = () => undefined;
      const session = new Promise(resolve => {
        answerSession = resolve;
      });
      engineAnswers(
        () => Promise.resolve({ valid: true }),
        () => session,
      );
      const asked = () => [...callsTo('dfe/export-sql'), ...validateCalls()];

      renderButton();

      await jest.advanceTimersByTimeAsync(1000);
      const button = screen.getByTestId('create-rule-from-search-button');
      expect(button).toBeDisabled();
      fireEvent.click(button);
      await jest.advanceTimersByTimeAsync(0);
      expect(asked()).toHaveLength(0);
      expect(createCalls()).toHaveLength(0);
      answerSession({ readOnly: true });
      await waitFor(() =>
        expect(
          screen.getByTestId('create-rule-from-search-button'),
        ).not.toBeVisible(),
      );
      await jest.advanceTimersByTimeAsync(1000);
      expect(asked()).toHaveLength(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('asks the engine when the session lookup fails, as outside DFE', async () => {
    engineAnswers(
      () => Promise.resolve({ valid: true }),
      () => Promise.reject(new Error('HTTP 404')),
    );

    renderButton();

    await waitFor(() => expect(validateCalls()).toHaveLength(1));
    expect(screen.getByTestId('create-rule-from-search-button')).toBeVisible();
  });

  const emptyFilter = () =>
    engineAnswers(() =>
      Promise.reject(
        refusedWith(422, {
          code: 'rule_empty_filter',
          detail: 'Rule not saved: ...',
          dropped_bounds: ['_timestamp_load < now()'],
        }),
      ),
    );

  const refusedButton = async () => {
    const button = screen.getByTestId('create-rule-from-search-button');
    await screen.findByTestId('create-rule-precheck-hint');
    return button;
  };

  it('shows nothing for a time-only search until the user acts', async () => {
    emptyFilter();

    renderButton();

    const button = await refusedButton();
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(screen.queryByTestId('create-rule-precheck')).toBeNull();
  });

  it('ties a short explanation to the button for focus and hover', async () => {
    emptyFilter();
    const user = userEvent.setup();

    renderButton();

    const button = await refusedButton();
    const hint = document.getElementById(
      button.getAttribute('aria-describedby') ?? '',
    );
    expect(hint).toHaveTextContent('This search only filters on time.');
    expect(hint).toHaveTextContent('The hunt sets its own time window.');
    await user.hover(button);
    expect(await screen.findByRole('tooltip')).toHaveTextContent(
      'This search only filters on time.',
    );
  });

  it('opens the full explanation on click, listing the bounds, and writes nothing', async () => {
    emptyFilter();
    const user = userEvent.setup();

    renderButton();

    await user.click(await refusedButton());

    const message = await screen.findByTestId('create-rule-precheck');
    expect(message).toHaveTextContent('This search only filters on time.');
    expect(message).toHaveTextContent('The hunt sets its own time window.');
    expect(message).toHaveTextContent('Left out of the rule:');
    expect(message).toHaveTextContent('_timestamp_load < now()');
    expect(createCalls()).toHaveLength(0);
  });

  it.each([
    ['Escape', (user: UserEvent) => user.keyboard('{Escape}')],
    ['an outside click', (user: UserEvent) => user.click(document.body)],
  ])('closes the explanation on %s', async (_name, act) => {
    emptyFilter();
    const user = userEvent.setup();

    renderButton();

    await user.click(await refusedButton());
    await screen.findByTestId('create-rule-precheck');
    await act(user);

    await waitFor(() =>
      expect(screen.queryByTestId('create-rule-precheck')).toBeNull(),
    );
  });

  it('leaves the keyboard in a field that an outside click goes to', async () => {
    emptyFilter();
    const user = userEvent.setup();
    render(
      <MantineProvider>
        <CreateRuleFromSearch chartConfig={CONFIG} sourceId="s1" />
        <input aria-label="search" />
      </MantineProvider>,
    );

    await user.click(await refusedButton());
    await screen.findByTestId('create-rule-precheck');
    const field = screen.getByRole('textbox');
    await user.click(field);
    await waitFor(() =>
      expect(screen.queryByTestId('create-rule-precheck')).toBeNull(),
    );
    await new Promise(resolve => setTimeout(resolve, 50));

    expect(field).toHaveFocus();
  });

  it('closes the explanation when the search changes', async () => {
    emptyFilter();
    const user = userEvent.setup();
    const { rerender } = renderButton();

    await user.click(await refusedButton());
    await screen.findByTestId('create-rule-precheck');
    rerender(
      <MantineProvider>
        <CreateRuleFromSearch
          chartConfig={{ ...CONFIG, select: '_json' } as ChartConfig}
          sourceId="s1"
        />
      </MantineProvider>,
    );

    await waitFor(() =>
      expect(screen.queryByTestId('create-rule-precheck')).toBeNull(),
    );
  });

  it('explains a search with nothing in it without asking the engine', async () => {
    engineAnswers(() => Promise.resolve({ valid: true }));
    const user = userEvent.setup();

    render(
      <MantineProvider>
        <CreateRuleFromSearch
          chartConfig={{ ...CONFIG, where: ' ', filters: [] } as ChartConfig}
          sourceId="s1"
        />
      </MantineProvider>,
    );

    await user.click(await refusedButton());
    expect(await screen.findByTestId('create-rule-precheck')).toHaveTextContent(
      'This search has no filter.',
    );
    expect(callsTo('dfe/export-sql')).toHaveLength(0);
    expect(validateCalls()).toHaveLength(0);
  });

  it("shows the engine's detail for any other refusal when opened", async () => {
    engineAnswers(() =>
      Promise.reject(
        refusedWith(422, {
          code: 'invalid_sql',
          detail: 'Rule not saved: unknown column nosuchcol',
        }),
      ),
    );
    const user = userEvent.setup();

    renderButton();

    await user.click(await refusedButton());
    expect(await screen.findByTestId('create-rule-precheck')).toHaveTextContent(
      'unknown column nosuchcol',
    );
    expect(createCalls()).toHaveLength(0);
  });

  it.each([
    ['the engine is unreachable (502)', 502, { error: 'no credential' }],
    ['the answer is not a refusal', 422, { detail: 'no code here' }],
  ])('leaves Create on when %s', async (_name, status, body) => {
    engineAnswers(() => Promise.reject(refusedWith(status, body)));

    renderButton();

    await waitFor(() => expect(validateCalls()).toHaveLength(1));
    await waitFor(() =>
      expect(
        screen.getByTestId('create-rule-from-search-button'),
      ).toBeEnabled(),
    );
    expect(screen.queryByTestId('create-rule-precheck')).toBeNull();
  });

  it.each([404, 405])(
    'leaves Create on for a %s from one source, and checks the next',
    async status => {
      let found = false;
      engineAnswers(() =>
        found
          ? Promise.resolve({
              valid: true,
              warnings: ['From the next source.'],
            })
          : Promise.reject(refusedWith(status, {})),
      );
      const user = userEvent.setup();

      const { rerender } = renderButton();

      const button = screen.getByTestId('create-rule-from-search-button');
      await waitFor(() => expect(validateCalls()).toHaveLength(1));
      await waitFor(() => expect(button).toBeEnabled());
      found = true;
      rerender(
        <MantineProvider>
          <CreateRuleFromSearch
            chartConfig={{ ...CONFIG, source: 's2' } as ChartConfig}
            sourceId="s2"
          />
        </MantineProvider>,
      );
      await waitFor(() => expect(validateCalls()).toHaveLength(2));
      await waitFor(() => expect(button).toBeEnabled());
      await user.click(button);

      expect(
        await screen.findByTestId('create-rule-precheck'),
      ).toHaveTextContent('From the next source.');
      expect(createCalls()).toHaveLength(0);
    },
  );

  const LOOSE = 'This rule matches part of a value.';
  const answersWithWarnings = () =>
    engineAnswers(() =>
      Promise.resolve({ valid: true, warnings: [LOOSE, 'Second warning.'] }),
    );

  /** Click Create Rule once the check has answered. */
  const clickCreate = async (user: UserEvent) => {
    const button = screen.getByTestId('create-rule-from-search-button');
    await waitFor(() => expect(validateCalls()).toHaveLength(1));
    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);
  };

  it('lists the warnings on the first click and creates from the list', async () => {
    jest.spyOn(window, 'open').mockImplementation(() => null);
    answersWithWarnings();
    const user = userEvent.setup();

    renderButton();

    expect(screen.queryByTestId('create-rule-precheck')).toBeNull();
    await clickCreate(user);
    const message = await screen.findByTestId('create-rule-precheck');
    expect(message).toHaveAttribute('role', 'dialog');
    expect(message).toHaveTextContent(LOOSE);
    expect(message).toHaveTextContent('Second warning.');
    expect(createCalls()).toHaveLength(0);

    await user.click(screen.getByTestId('create-rule-confirm'));

    await waitFor(() => expect(createCalls()).toHaveLength(1));
    await waitFor(() =>
      expect(screen.queryByTestId('create-rule-precheck')).toBeNull(),
    );
  });

  it('sends one create for two presses of the confirm button', async () => {
    let answer: (rule: unknown) => void = () => undefined;
    const create = new Promise(resolve => {
      answer = resolve;
    });
    engineAnswers(
      () => Promise.resolve({ valid: true, warnings: [LOOSE] }),
      undefined,
      () => create,
    );
    jest.spyOn(window, 'open').mockImplementation(() => null);
    const user = userEvent.setup();

    renderButton();
    await clickCreate(user);
    const confirm = await screen.findByTestId('create-rule-confirm');
    fireEvent.click(confirm);
    fireEvent.click(confirm);

    await waitFor(() => expect(createCalls()).toHaveLength(1));
    const button = screen.getByTestId('create-rule-from-search-button');
    // Natively disabled, so no key opens the popover for a second one.
    expect(button).toBeDisabled();
    answer({ id: 'r1' });
    await waitFor(() => expect(button).toBeEnabled());
    expect(createCalls()).toHaveLength(1);
  });

  it('scrolls a long warning list and leaves the confirm button outside it', async () => {
    answersWithWarnings();
    const user = userEvent.setup();

    renderButton();
    await clickCreate(user);

    const list = await screen.findByTestId('create-rule-warnings');
    expect(list).toHaveStyle({ overflowY: 'auto', maxHeight: '40vh' });
    expect(list).not.toContainElement(
      screen.getByTestId('create-rule-confirm'),
    );
  });

  it('is worked by keyboard alone, and a second Enter creates nothing', async () => {
    answersWithWarnings();
    const user = userEvent.setup();

    renderButton();
    const button = screen.getByTestId('create-rule-from-search-button');
    await waitFor(() => expect(validateCalls()).toHaveLength(1));
    await waitFor(() => expect(button).toBeEnabled());
    button.focus();
    await user.keyboard('{Enter}');
    const list = await screen.findByTestId('create-rule-warnings');
    await waitFor(() => expect(list).toHaveFocus());
    await user.keyboard('{Enter}');
    expect(createCalls()).toHaveLength(0);
    await user.keyboard('{Escape}');

    await waitFor(() => expect(button).toHaveFocus());
    expect(createCalls()).toHaveLength(0);
  });

  it('writes nothing when the warnings are dismissed', async () => {
    answersWithWarnings();
    const user = userEvent.setup();

    renderButton();

    await clickCreate(user);
    await screen.findByTestId('create-rule-precheck');
    await user.keyboard('{Escape}');

    await waitFor(() =>
      expect(screen.queryByTestId('create-rule-precheck')).toBeNull(),
    );
    expect(createCalls()).toHaveLength(0);
  });

  it.each([
    ['no warnings key', { valid: true }],
    ['an empty list', { valid: true, warnings: [] }],
    ['warnings that are not a list', { valid: true, warnings: 'loose' }],
    ['a list with no text in it', { valid: true, warnings: [1, null] }],
    ['no body', null],
  ])('creates on one click for %s', async (_name, body) => {
    jest.spyOn(window, 'open').mockImplementation(() => null);
    engineAnswers(() => Promise.resolve(body));
    const user = userEvent.setup();

    renderButton();

    await clickCreate(user);

    await waitFor(() => expect(createCalls()).toHaveLength(1));
    expect(screen.queryByTestId('create-rule-precheck')).toBeNull();
  });

  const UNCONFIRMED = 'The rule may have been created';
  const UNCONFIRMED_TEXT = 'Check Rules before you create it again';
  const RULES = 'http://dfe-ui.test/rules';
  it.each([
    ['504', refusedWith(504, {}), UNCONFIRMED, UNCONFIRMED_TEXT, RULES],
    ['500', refusedWith(500, {}), UNCONFIRMED, UNCONFIRMED_TEXT, RULES],
    [
      'proxy’s 502',
      refusedWith(502, new SyntaxError('Unexpected token <')),
      UNCONFIRMED,
      UNCONFIRMED_TEXT,
      RULES,
    ],
    [
      '502 the engine sent',
      refusedWith(502, { detail: 'Bad gateway' }),
      UNCONFIRMED,
      UNCONFIRMED_TEXT,
      RULES,
    ],
    [
      '502 for a refused session',
      refusedWith(502, { engineStatus: 401 }),
      'Rule engine unreachable',
      'did not accept this session',
      null,
    ],
    [
      'lost connection',
      new TypeError('Failed to fetch'),
      UNCONFIRMED,
      UNCONFIRMED_TEXT,
      RULES,
    ],
    [
      '409',
      refusedWith(409, { detail: 'That name is taken' }),
      'Failed to create rule',
      'That name is taken',
      null,
    ],
  ])(
    'says what a %s from the create call means',
    async (_name, failure, title, text, link) => {
      const show = jest.mocked(notifications.show);
      show.mockClear();
      engineAnswers(
        () => Promise.resolve({ valid: true }),
        undefined,
        () => Promise.reject(failure),
      );

      renderButton();

      await clickCreate(userEvent.setup());
      await waitFor(() => expect(show).toHaveBeenCalledTimes(1));
      expect(show.mock.calls[0][0].title).toBe(title);
      const { container } = render(
        <MantineProvider>{show.mock.calls[0][0].message}</MantineProvider>,
      );
      expect(container).toHaveTextContent(text);
      expect(container.querySelector('a')?.getAttribute('href') ?? null).toBe(
        link,
      );
    },
  );

  it('calls a failed export a failure, as nothing reached the engine', async () => {
    const show = jest.mocked(notifications.show);
    show.mockClear();
    engineAnswers(() => Promise.resolve({ valid: true }));
    const user = userEvent.setup();
    renderButton();
    const button = screen.getByTestId('create-rule-from-search-button');
    await waitFor(() => expect(validateCalls()).toHaveLength(1));
    await waitFor(() => expect(button).toBeEnabled());
    hdxServerMock.mockReturnValue({
      json: () => Promise.reject(new TypeError('Failed to fetch')),
    });

    await user.click(button);

    await waitFor(() =>
      expect(show).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'Failed to create rule' }),
      ),
    );
  });

  const PR = 'https://git.example.com/deploy/pull/7';
  const OPENED = [['http://dfe-ui.test/rules/r1', '_blank']];
  const HELD_TITLE = 'r1 is waiting for review';
  const HELD_TEXT = 'It appears there once a reviewer accepts it.';
  it.each([
    ['a landed rule', {}, OPENED, [], [], null],
    ['a warning listed before', { warnings: [LOOSE] }, OPENED, [], [], null],
    [
      'a warning not listed before',
      { warnings: [LOOSE, 'Matched 9,000 events.'] },
      OPENED,
      ['Check this rule: r1'],
      ['Matched 9,000 events.'],
      null,
    ],
    [
      'a held rule with a pull request',
      { review_required: true, pr_url: PR },
      [],
      [HELD_TITLE],
      [HELD_TEXT],
      PR,
    ],
    [
      'a held rule sent again, which has no address',
      { review_required: true, warnings: ['No new one was made.'] },
      [],
      [HELD_TITLE],
      [HELD_TEXT, 'Ask your DFE administrator', 'No new one was made.'],
      null,
    ],
  ])(
    'opens the rule or says where it is: %s',
    async (_name, answer, opened, titles, texts, link) => {
      const open = jest.spyOn(window, 'open').mockImplementation(() => null);
      open.mockClear();
      const show = jest.mocked(notifications.show);
      show.mockClear();
      engineAnswers(
        () => Promise.resolve({ valid: true, warnings: [LOOSE] }),
        undefined,
        () => Promise.resolve({ id: 'r1', display_name: 'r1', ...answer }),
      );
      const user = userEvent.setup();

      renderButton();
      await clickCreate(user);
      await user.click(await screen.findByTestId('create-rule-confirm'));
      const button = screen.getByTestId('create-rule-from-search-button');
      await waitFor(() => expect(createCalls()).toHaveLength(1));
      await waitFor(() => expect(button).toBeEnabled());

      expect(open.mock.calls).toEqual(opened);
      expect(show.mock.calls.map(([notice]) => notice.title)).toEqual(titles);
      const { container } = render(
        <MantineProvider>{show.mock.calls[0]?.[0].message}</MantineProvider>,
      );
      texts.forEach(text => expect(container).toHaveTextContent(text));
      expect(container).not.toHaveTextContent(LOOSE);
      expect(container.querySelector('a')?.getAttribute('href') ?? null).toBe(
        link,
      );
    },
  );

  it('closes the explanation on a time-range change the check ignores', async () => {
    const rangedConfig: ChartConfigWithDateRange = {
      ...CONFIG,
      dateRange: [new Date(0), new Date(1000)],
    };
    emptyFilter();
    const user = userEvent.setup();
    const { rerender } = renderButton();

    await user.click(await refusedButton());
    await screen.findByTestId('create-rule-precheck');
    rerender(
      <MantineProvider>
        <CreateRuleFromSearch chartConfig={rangedConfig} sourceId="s1" />
      </MantineProvider>,
    );

    await waitFor(() =>
      expect(screen.queryByTestId('create-rule-precheck')).toBeNull(),
    );
    expect(validateCalls()).toHaveLength(1);
  });
});
