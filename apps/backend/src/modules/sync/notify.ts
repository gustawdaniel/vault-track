import { EventEmitter } from 'node:events';

/** Wakes long-polling `/pull` requests of a group when new events were written. */
export const syncEventEmitter = new EventEmitter();
syncEventEmitter.setMaxListeners(1000);

export function notifySyncClients(groupId: string): void {
    syncEventEmitter.emit(`push:${groupId}`);
}
