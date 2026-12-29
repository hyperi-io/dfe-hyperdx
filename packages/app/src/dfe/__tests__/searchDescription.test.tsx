/**
 * The capped "Searching for" text is read without the search panel closing,
 * which it does when the textarea loses focus.
 */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

// The listeners come in with the brand, which upstream's theme wrapper loads.
import '@/dfe/brand';

function renderPanel(scrollHeight: number) {
  render(
    <>
      <textarea aria-label="search" />
      <div data-testid="search-query-description">
        <span>Matching a long list</span>
      </div>
    </>,
  );
  const description = screen.getByTestId('search-query-description');
  Object.defineProperties(description, {
    clientHeight: { value: 100 },
    scrollHeight: { value: scrollHeight },
  });
  return { description, input: screen.getByRole('textbox') };
}

describe('the capped search description', () => {
  it('leaves focus in the search box when it is pressed', async () => {
    const user = userEvent.setup();
    const { input } = renderPanel(300);
    await user.click(input);

    await user.click(screen.getByText('Matching a long list'));

    expect(input).toHaveFocus();
  });

  it.each([
    ['scrolls a long one by Page Down', 300, '{PageDown}', 100],
    ['comes back by Page Up', 300, '{PageDown}{PageDown}{PageUp}', 100],
    ['leaves the keys alone when it all fits', 100, '{PageDown}', 0],
    ['leaves Shift and Page Down alone', 300, '{Shift>}{PageDown}{/Shift}', 0],
  ])('%s', async (_name, scrollHeight, keys, expected) => {
    const user = userEvent.setup();
    const { description, input } = renderPanel(scrollHeight);
    await user.click(input);

    await user.keyboard(keys);

    expect(description.scrollTop).toBe(expected);
  });
});
