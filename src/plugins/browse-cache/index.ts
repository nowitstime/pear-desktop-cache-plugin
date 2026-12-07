import { t } from '@/i18n';
import { createAddToToastAction } from '@/plugins/utils/renderer';
import { createPlugin } from '@/utils';

import { DEFAULT_CONFIG, IPC_CLEAR_CACHE } from './constants';
import { BrowseFetchInterceptor } from './interceptor';
import { BrowseCacheStore } from './storage';
import type { BrowseCacheConfig } from './types';

import type { AppElement } from '@/types/queue';

export type { BrowseCacheConfig } from './types';

export default createPlugin({
  name: () => t('plugins.browse-cache.name'),
  description: () => t('plugins.browse-cache.description'),
  restartNeeded: false,
  config: {
    ...DEFAULT_CONFIG,
  } as BrowseCacheConfig,
  menu: async ({ getConfig, setConfig, window }) => {
    const config = await getConfig();

    return [
      {
        label: t('plugins.browse-cache.menu.cache-playlists'),
        type: 'checkbox',
        checked: config.cachePlaylists,
        click(item) {
          setConfig({ cachePlaylists: item.checked });
        },
      },
      {
        label: t('plugins.browse-cache.menu.clear-cache'),
        type: 'normal',
        click() {
          window.webContents.send(IPC_CLEAR_CACHE);
        },
      },
    ];
  },
  renderer: {
    config: { ...DEFAULT_CONFIG } as BrowseCacheConfig,
    store: null as BrowseCacheStore | null,
    interceptor: null as BrowseFetchInterceptor | null,
    async start(context) {
      this.config = {
        ...DEFAULT_CONFIG,
        ...(await context.getConfig()),
      };

      const store = new BrowseCacheStore();
      const interceptor = new BrowseFetchInterceptor({
        store,
        getConfig: () => this.config,
        target: window,
      });

      this.store = store;
      this.interceptor = interceptor;
      interceptor.install();

      context.ipc.on(IPC_CLEAR_CACHE, async () => {
        await this.store?.clear();
        const app = document.querySelector<AppElement>('ytmusic-app');
        app?.handleAddToToastAction?.(
          createAddToToastAction(t('plugins.browse-cache.toast.cleared')),
        );
      });
    },
    async onConfigChange(newConfig) {
      const wasCachingPlaylists = this.config.cachePlaylists;
      this.config = {
        ...DEFAULT_CONFIG,
        ...newConfig,
      };

      if (wasCachingPlaylists && !this.config.cachePlaylists) {
        await this.store?.deleteByEntityType('playlist');
      }
    },
    stop(context) {
      context.ipc.removeAllListeners(IPC_CLEAR_CACHE);
      this.interceptor?.uninstall();
      this.interceptor = null;
      this.store?.close();
      this.store = null;
    },
  },
});
