import React, { act } from 'react';
import { createRoot } from 'test-renderer';
import { expect, it } from 'vitest';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { useFailedLoad } from './useFailedLoad';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

it('stays failed while a first load is tried again, and ends with the answer', async () => {
  const answers: { resolve: (value: string) => void; reject: (error: Error) => void }[] = [];
  const seen: { failed: boolean; isError: boolean }[] = [];
  let retry = () => {};
  function Screen() {
    const query = useQuery({ queryKey: ['x'], retry: false, queryFn: () => new Promise<string>((resolve, reject) => { answers.push({ resolve, reject }); }) });
    retry = () => { void query.refetch(); };
    seen.push({ failed: useFailedLoad(query.isError, query.isPending), isError: query.isError });
    return null;
  }
  const settle = (work: () => void) => act(async () => { work(); await new Promise(done => setTimeout(done, 5)); });
  const root = createRoot();
  await settle(() => root.render(<QueryClientProvider client={new QueryClient()}><Screen /></QueryClientProvider>));
  expect(seen.at(-1)).toEqual({ failed: false, isError: false });
  await settle(() => answers[0].reject(new Error('offline')));
  expect(seen.at(-1)).toEqual({ failed: true, isError: true });
  await settle(() => retry());
  expect(seen.at(-1)).toEqual({ failed: true, isError: false });
  await settle(() => answers[1].resolve('here'));
  expect(seen.at(-1)).toEqual({ failed: false, isError: false });
  await act(async () => root.unmount());
});
