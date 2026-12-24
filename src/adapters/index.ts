import type { AdapterConfig, BackendId, StorageAdapter } from '../types';
import type { httpJson } from '../http';
import { FirebaseAdapter } from './firebase';
import { PocketBaseAdapter } from './pocketbase';

export function createAdapter(backend: BackendId, config: AdapterConfig, http?: typeof httpJson): StorageAdapter {
  switch (backend) {
    case 'firebase':
      return new FirebaseAdapter(config, http);
    case 'pocketbase':
      return new PocketBaseAdapter(config, http);
    default:
      throw new Error('Unsupported storage backend');
  }
}
