import React, { act } from 'react';
import { createRoot } from 'test-renderer';
import { expect, it } from 'vitest';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { loadFailed } from './loadFailed';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

async function screen() {
  const answers: { resolve: (value: string) => void; reject: (error: Error) => void }[] = [];
  const seen: { failed: boolean; isError: boolean }[] = [];
  let retry = () => {};
  function Screen({ week, enabled = true }: { week: string; enabled?: boolean }) {
    const query = useQuery({ queryKey: [week], enabled, retry: false, queryFn: () => new Promise<string>((resolve, reject) => { answers.push({ resolve, reject }); }) });
    retry = () => { void query.refetch(); };
    seen.push({ failed: loadFailed(query), isError: query.isError });
    return null;
  }
  const settle = (work: () => void) => act(async () => { work(); await new Promise(done => setTimeout(done, 5)); });
  const root = createRoot();
  const client = new QueryClient();
  const show = (week: string, enabled?: boolean) => settle(() => root.render(<QueryClientProvider client={client}><Screen week={week} enabled={enabled} /></QueryClientProvider>));
  await show('this week');
  return { answers, client, seen, settle, show, retry: () => settle(() => retry()), close: () => act(async () => root.unmount()) };
}

it('stays failed while a first load is tried again, and ends with the answer', async () => {
  const { answers, seen, settle, retry, close } = await screen();
  expect(seen.at(-1)).toEqual({ failed: false, isError: false });
  await settle(() => answers[0].reject(new Error('offline')));
  expect(seen.at(-1)).toEqual({ failed: true, isError: true });
  await retry();
  expect(seen.at(-1)).toEqual({ failed: true, isError: false });
  await settle(() => answers[1].resolve('here'));
  expect(seen.at(-1)).toEqual({ failed: false, isError: false });
  await close();
});

it('never carries one week’s failure to another, or to a load that was turned off', async () => {
  const { answers, client, seen, settle, show, close } = await screen();
  await settle(() => answers[0].reject(new Error('offline')));
  seen.length = 0;
  await show('next week');
  expect(seen.map(({ failed }) => failed)).not.toContain(true);
  await show('this week', false);
  await settle(() => client.removeQueries({ queryKey: ['this week'] }));
  await show('this week', false);
  expect(seen.at(-1)).toEqual({ failed: false, isError: false });
  await close();
});
