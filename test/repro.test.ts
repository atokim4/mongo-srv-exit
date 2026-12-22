import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startLab, type Lab } from '../src/repro/lab.js';
import { CASES, DRIVERS, runCase } from '../src/repro/scenarios.js';

const driver = (module: string) => {
  const d = DRIVERS.find((x) => x.module === module);
  if (!d) throw new Error(`no driver ${module}`);
  return d;
};
const kase = (id: string) => {
  const c = CASES.find((x) => x.id === id);
  if (!c) throw new Error(`no case ${id}`);
  return c;
};

describe('srv-repro (localhost only)', () => {
  let lab: Lab;
  beforeAll(async () => {
    lab = await startLab();
  });
  afterAll(async () => {
    await lab?.stop();
  });

  it('honest SRV record reaches the legit server on every driver', async () => {
    for (const d of DRIVERS) {
      const r = await runCase(lab, d, kase('control-srv'));
      expect(r.outcome, d.module).toBe('legit');
      expect(r.rogueConnections).toBe(0);
    }
  });

  it.each(['mongoose-8', 'mongodb-620', 'mongodb-622', 'mongodb-770'])('%s follows a crafted SRV target to the rogue server', async (m) => {
    for (const id of ['crafted-slash', 'crafted-query', 'crafted-hash']) {
      const r = await runCase(lab, driver(m), kase(id));
      expect(r.outcome, id).toBe('rogue');
      expect(r.rogueConnections).toBeGreaterThan(0);
    }
  });

  it.each(['mongodb-780', 'mongodb-7101', 'mongodb-800'])('%s rejects the crafted target before connecting', async (m) => {
    for (const id of ['crafted-slash', 'crafted-query', 'crafted-hash']) {
      const r = await runCase(lab, driver(m), kase(id));
      expect(r.outcome, id).toBe('rejected');
      expect(r.detail).toMatch(/MongoAPIError/);
      expect(r.rogueConnections).toBe(0);
    }
  });

  it('host-list workaround never queries SRV, even on the vulnerable driver', async () => {
    const r = await runCase(lab, driver('mongodb-620'), kase('workaround-hostlist'));
    expect(r.outcome).toBe('legit');
    expect(r.srvQueries).toBe(0);
  });
});
