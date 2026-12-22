import dns2 from 'dns2';

const { Packet } = dns2;

export interface SrvAnswer {
  target: string;
  port: number;
}

export interface DnsStub {
  /** "127.0.0.1:PORT", ready for dns.promises.setServers */
  server: string;
  /** Every question received, in order, as "TYPE name". */
  queries: string[];
  setSrv(name: string, answers: SrvAnswer[]): void;
  close(): Promise<void>;
}

/**
 * A tiny authoritative-looking DNS server on 127.0.0.1 (UDP, random port).
 * It only answers the SRV names it was told about; everything else gets an
 * empty NOERROR response, which Node surfaces as ENODATA / ENOTFOUND.
 * Nothing here ever talks to a real resolver.
 */
export async function startDnsStub(): Promise<DnsStub> {
  const srv = new Map<string, SrvAnswer[]>();
  const queries: string[] = [];

  const server = dns2.createServer({
    udp: true,
    handle: (request, send) => {
      const response = Packet.createResponseFromRequest(request);
      const question = request.questions[0];
      if (question) {
        const typeName = question.type === Packet.TYPE.SRV ? 'SRV' : question.type === Packet.TYPE.TXT ? 'TXT' : String(question.type);
        queries.push(`${typeName} ${question.name}`);
        const answers = question.type === Packet.TYPE.SRV ? srv.get(question.name.toLowerCase()) : undefined;
        for (const a of answers ?? []) {
          // dns2 encodes plain records; its typings only describe parsed Resource objects.
          const record = {
            name: question.name,
            type: Packet.TYPE.SRV,
            class: Packet.CLASS.IN,
            ttl: 1,
            priority: 0,
            weight: 0,
            port: a.port,
            target: a.target,
          };
          response.answers.push(record as unknown as (typeof response.answers)[number]);
        }
      }
      send(response);
    },
  });

  await server.listen({ udp: { port: 0, address: '127.0.0.1' } });
  const udp = server.addresses().udp;
  if (!udp) throw new Error('DNS stub failed to bind a UDP port');
  const { port } = udp;

  return {
    server: `127.0.0.1:${port}`,
    queries,
    setSrv(name, answers) {
      srv.set(name.toLowerCase(), answers);
    },
    async close() {
      await server.close();
    },
  };
}
