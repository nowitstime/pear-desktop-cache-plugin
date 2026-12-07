// Local shim mirroring pear-devs/pear-desktop's src/types/queue.ts (toast subset).
// Not copied when installing src/plugins/browse-cache/ into Pear Desktop.

export type AddToToastAction = {
  addToToastAction: {
    item: {
      notificationTextRenderer: {
        successResponseText: { simpleText: string };
      };
    };
  };
};

export type AppAPI = {
  handleAddToToastAction(action: AddToToastAction): void;
};

export type AppElement = HTMLElement & AppAPI;
