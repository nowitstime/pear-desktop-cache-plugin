// Local shim mirroring pear-devs/pear-desktop's src/types/contexts.ts.
// Not copied when installing src/plugins/browse-cache/ into Pear Desktop.

import type { PluginConfig } from './plugins';

export interface BaseContext<Config extends PluginConfig> {
  getConfig: () => Promise<Config> | Config;
  setConfig: (conf: Partial<Omit<Config, 'enabled'>>) => Promise<void> | void;
}

export interface WebContentsLike {
  send: (channel: string, ...args: unknown[]) => void;
}

export interface BrowserWindowLike {
  webContents: WebContentsLike;
}

export interface BackendContext<
  Config extends PluginConfig,
> extends BaseContext<Config> {
  ipc: {
    send: WebContentsLike['send'];
    handle: (event: string, listener: (...args: unknown[]) => unknown) => void;
    on: (event: string, listener: (...args: unknown[]) => unknown) => void;
    removeHandler: (channel: string) => void;
  };
  window: BrowserWindowLike;
}

export interface MenuContext<
  Config extends PluginConfig,
> extends BaseContext<Config> {
  window: BrowserWindowLike;
  refresh: () => Promise<void> | void;
}

export type PreloadContext<Config extends PluginConfig> = BaseContext<Config>;

export interface RendererContext<
  Config extends PluginConfig,
> extends BaseContext<Config> {
  ipc: {
    send: (channel: string, ...args: unknown[]) => void;
    invoke: (channel: string, ...args: unknown[]) => Promise<unknown>;
    on: (event: string, listener: (...args: unknown[]) => unknown) => void;
    removeAllListeners: (event: string) => void;
  };
}
