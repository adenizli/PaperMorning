import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { Citations } from '../../src/components/citations';
import { Paragraphs, SourceLink } from '../../src/components/editorial';
import { current } from '../fixtures';

afterEach(cleanup);

describe('source and citation components', () => {
  it('navigates to the correct edition article and renders unresolved citations as text', async () => {
    const click = userEvent.setup();
    render(
      <MemoryRouter>
        <Routes>
          <Route
            path="/"
            element={
              <Citations
                issueId={current.id}
                papers={current.content.articles}
                keys={['P3', 'P99', 'P3']}
              />
            }
          />
          <Route
            path={`/issues/${current.id}/articles/${current.content.articles[2].key}`}
            element={<h1>Atıf hedefi</h1>}
          />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByText('P99')).not.toHaveAttribute('href');
    await click.click(screen.getByRole('link', { name: /^P3/ }));
    expect(screen.getByRole('heading', { name: 'Atıf hedefi' })).toBeVisible();
  });

  it('renders source markup as text and refuses a non-HTTP link', () => {
    render(
      <>
        <Paragraphs text="<em>Ham kaynak metni</em>" />
        <SourceLink url="javascript:void(0)">Kaynak</SourceLink>
      </>,
    );
    expect(screen.getByText('<em>Ham kaynak metni</em>')).toBeVisible();
    expect(screen.queryByRole('link')).toBeNull();
  });
});
