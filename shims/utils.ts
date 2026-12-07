// Local shim mirroring pear-devs/pear-desktop's src/utils/index.ts.
// Not copied when installing src/plugins/browse-cache/ into Pear Desktop.

import type { PluginConfig, PluginDef } from './types/plugins';

export const LoggerPrefix = '[YTMusic]';

export const createPlugin = <
  BackendProperties,
  PreloadProperties,
  RendererProperties,
  Config extends PluginConfig = PluginConfig,
>(
  def: PluginDef<
    BackendProperties,
    PreloadProperties,
    RendererProperties,
    Config
  > & {
    config?: Omit<Config, 'enabled'> & {
      enabled: boolean;
    };
  },
) => def;
