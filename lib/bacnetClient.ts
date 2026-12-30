/**
 * Shared bacstack client(s) per local UDP port, to avoid multiple instances
 * binding the same port when you have multiple devices.
 */
import Bacnet from 'bacstack';
import { RuntimeLogger } from './logging';

type BacnetClient = any;
type BacnetLogger = RuntimeLogger;
type BacnetModule = {
  new (options: {
    port: number;
    apduTimeout: number;
    apduSize: number;
  }): BacnetClient;
  enum: Record<string, any>;
};

const clientsByPort = new Map<number, BacnetClient>();
let bacnetLogger: BacnetLogger | undefined;
const LOGGED_PACKET_BYTES = 64;

/**
 * bacstack decodes packets inside the UDP socket callback without guarding against malformed input,
 * so any host on the network could crash the app with a truncated packet. Drop such packets instead.
 * bacstack binds `_receiveData` in its constructor, so it has to be overridden here, not on an instance.
 * A request whose reply is dropped is settled by the caller's own timeout.
 */
class PacketGuardedBacnet extends Bacnet {
  _receiveData(packet: unknown, remoteAddress?: string) {
    try {
      super._receiveData(packet, remoteAddress);
    } catch (err) {
      bacnetLogger?.error('bacnet.client.packet_dropped', 'Dropped BACnet packet that could not be processed', err, {
        component: 'bacnet',
        port: this._settings.port,
        remoteAddress,
        ...(Buffer.isBuffer(packet) ? {
          packetLength: packet.length,
          packetHex: packet.toString('hex', 0, LOGGED_PACKET_BYTES),
        } : {}),
      });
    }
  }
}

const defaultBacnetModule = PacketGuardedBacnet as unknown as BacnetModule;
let bacnetModule = defaultBacnetModule;

export function setBacnetLogger(logger: BacnetLogger) {
  bacnetLogger = logger;
}

export function setBacnetModuleForTests(module: BacnetModule) {
  clientsByPort.clear();
  bacnetLogger = undefined;
  bacnetModule = module;
}

export function resetBacnetClientStateForTests() {
  clientsByPort.clear();
  bacnetLogger = undefined;
  bacnetModule = defaultBacnetModule;
}

export function getBacnetClient(port: number): BacnetClient {
  const p = Number(port) || 47808;

  const existing = clientsByPort.get(p);
  if (existing) return existing;

  const BacnetModule = bacnetModule;
  const client = new BacnetModule({
    port: p,
    apduTimeout: 15000,
    apduSize: 1476, // typical max ethernet APDU
  });

  // Prevent unhandled error events from crashing the app
  client.on('error', (err: any) => {
    bacnetLogger?.error('bacnet.client.error', 'BACnet client emitted an error event', err, {
      component: 'bacnet',
      port: p,
    });
  });

  clientsByPort.set(p, client);
  return client;
}

export const BacnetEnums = new Proxy({} as Record<string, any>, {
  get(_target, property) {
    return bacnetModule.enum?.[property as keyof typeof bacnetModule.enum];
  },
});
