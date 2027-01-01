import { beforeEach, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({ alert: vi.fn(), openSettings: vi.fn() }));
vi.mock('react-native', () => ({ Alert: { alert: m.alert }, Linking: { openSettings: m.openSettings } }));
import { askForAccess } from './photoAccess';
beforeEach(() => { m.alert.mockReset(); m.openSettings.mockReset(); });

it.each([['camera', 'Camera access is off'], ['photos', 'Photo access is off']] as const)('opens Settings when %s access was turned down', async (to, title) => {
  m.openSettings.mockResolvedValue(undefined);
  askForAccess(to);
  expect(m.alert.mock.calls[0][0]).toBe(title);
  m.alert.mock.calls[0][2].find((button: { text: string }) => button.text === 'Open Settings').onPress();
  expect(m.openSettings).toHaveBeenCalledOnce();
});

it('says where to go when Settings can’t be opened', async () => {
  m.openSettings.mockRejectedValue(new Error('no'));
  askForAccess('camera');
  m.alert.mock.calls[0][2][1].onPress();
  await vi.waitFor(() => expect(m.alert).toHaveBeenCalledTimes(2));
  expect(m.alert.mock.calls[1][0]).toBe('Couldn’t open Settings');
});
