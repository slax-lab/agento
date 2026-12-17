import { requireOptionalNativeModule } from 'expo';

const activity = requireOptionalNativeModule<{ displayStatus(running: number, waiting: number): Promise<void> }>('AgentoTransfer');
let updates = Promise.resolve();

export function display(running: number, waiting: number) {
  updates = updates.catch(() => {}).then(() => activity?.displayStatus(running, waiting));
  return updates;
}
