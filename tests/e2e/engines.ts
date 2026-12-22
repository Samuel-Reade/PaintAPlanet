import { mkdirSync } from 'node:fs';
import { chromium, firefox, webkit, type Browser, type BrowserType } from '@playwright/test';

export const ENGINES = { Chromium: chromium, Firefox: firefox, WebKit: webkit } as const;
export type Engine = keyof typeof ENGINES;

/** Starts a browser of its own for one test. Close it afterwards. */
export async function launch(engine: Engine): Promise<Browser> {
  const type: BrowserType = ENGINES[engine];
  if (engine === 'Chromium') {
    return type.launch({ args: process.platform === 'darwin' ? ['--use-angle=metal', '--enable-gpu'] : [] });
  }
  if (engine === 'WebKit') return type.launch();
  // Firefox stops with "Could not find profile folder" if it may not write to
  // the real home folder, so it gets an empty one that the next run replaces.
  const home = new URL('../../test-results/firefox-home/', import.meta.url).pathname;
  mkdirSync(`${home}Library/Application Support`, { recursive: true });
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
  return type.launch({ env: { ...env, HOME: home, CFFIXED_USER_HOME: home } });
}
