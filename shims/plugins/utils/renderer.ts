// Local shim mirroring pear-devs/pear-desktop's src/plugins/utils/renderer/index.ts.
// Not copied when installing src/plugins/browse-cache/ into Pear Desktop.

import type { AddToToastAction } from '../../types/queue';

export const createAddToToastAction = (message: string): AddToToastAction => ({
  addToToastAction: {
    item: {
      notificationTextRenderer: {
        successResponseText: { simpleText: message },
      },
    },
  },
});
