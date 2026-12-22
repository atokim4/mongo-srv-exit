import dns from 'node:dns';
import type { LookupAddress, LookupOptions } from 'node:dns';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { MongoClient as AdminClient } from 'mongodb-7101';
import { startDnsStub, type DnsStub } from './dnsStub.js';

/** Parent domain the app "expects" its cluster to live under. Reserved TLD (RFC 2606), never resolvable for real. */
export const EXPECTED_DOMAIN = 'example.test';

export interface Lab {
  dns: DnsStub;
  legitPort: number;
  roguePort: number;
  /** Hostnames the driver asked the OS resolver for (via our lookup hook), in order. */
  lookups: string[];
  /** net.connect lookup hook: *.example.test -> 127.0.0.1, everything else refused. */
  lookup: typeof dns.lookup;
  rogueConnectionsCreated(): Promise<number>;
  stop(): Promise<void>;
}

const MARKER_DB = 'srvlab';

async function seed(uri: string, name: string): Promise<void> {
  const client = new AdminClient(uri, { directConnection: true });
  try {
    await client.db(MARKER_DB).collection('whoami').insertOne({ _id: 'server' as never, name });
  } finally {
    await client.close();
  }
}

/**
 * Two throwaway mongod processes on 127.0.0.1 ("legit" and "rogue") plus a DNS stub.
 * Both servers carry a marker document so a client can tell which one it actually reached.
 */
export async function startLab(): Promise<Lab> {
  const [legit, rogue] = await Promise.all([MongoMemoryServer.create(), MongoMemoryServer.create()]);
  const legitPort = Number(new URL(legit.getUri()).port);
  const roguePort = Number(new URL(rogue.getUri()).port);
  await seed(legit.getUri(), 'legit');
  await seed(rogue.getUri(), 'rogue');

  const stub = await startDnsStub();
  // Every driver version resolves SRV/TXT through dns.promises; point both default resolvers at the stub.
  const previousServers = dns.getServers();
  dns.setServers([stub.server]);
  dns.promises.setServers([stub.server]);

  const rogueAdmin = new AdminClient(rogue.getUri(), { directConnection: true });
  await rogueAdmin.connect();

  const lookups: string[] = [];
  const lookup = ((hostname: string, options: LookupOptions | number | ((...a: unknown[]) => void), callback?: (...a: unknown[]) => void) => {
    const cb = (typeof options === 'function' ? options : callback) as (err: NodeJS.ErrnoException | null, address?: string | LookupAddress[], family?: number) => void;
    const all = typeof options === 'object' && options !== null && options.all === true;
    lookups.push(hostname);
    const host = hostname.toLowerCase().replace(/\.$/, '');
    if (host === 'localhost' || host.endsWith(`.${EXPECTED_DOMAIN}`)) {
      if (all) cb(null, [{ address: '127.0.0.1', family: 4 }]);
      else cb(null, '127.0.0.1', 4);
      return;
    }
    const err: NodeJS.ErrnoException = new Error(`lab lookup refused ${hostname}`);
    err.code = 'ENOTFOUND';
    cb(err);
  }) as unknown as typeof dns.lookup;

  return {
    dns: stub,
    legitPort,
    roguePort,
    lookups,
    lookup,
    async rogueConnectionsCreated() {
      const status = await rogueAdmin.db('admin').command({ serverStatus: 1 });
      return Number(status.connections.totalCreated);
    },
    async stop() {
      await rogueAdmin.close();
      await stub.close();
      dns.setServers(previousServers);
      dns.promises.setServers(previousServers);
      await Promise.all([legit.stop(), rogue.stop()]);
    },
  };
}

export { MARKER_DB };
