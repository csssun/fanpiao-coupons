import http from 'node:http';
import os from 'node:os';
import { randomBytes } from 'node:crypto';
import { BlockList } from 'node:net';

// No discovery service, tunnels or changes to the OS firewall. Explicitly started by the owner.
const rand = () => randomBytes(24).toString('base64url');
export function allowedNetworks(interfaces = os.networkInterfaces()) {
  const list = [];
  for (const [name, info] of Object.entries(interfaces)) {
    if (
      /vpn|vmware|virtual|hyper-v|tap-|wireguard|vbox|docker|wsl|tailscale|vEthernet|bluetooth/i.test(name)
    )
      continue;
    for (const i of info || []) {
      if (
        i.family !== 'IPv4' ||
        i.internal ||
        !i.cidr ||
        !/^(192\.168\.|10\.|172\.(?:1[6-9]|2[0-9]|3[01])\.)/.test(i.address)
      )
        continue;
      const bits = Number(i.cidr.split('/')[1]);
      if (!Number.isInteger(bits) || bits < 8 || bits > 30) continue;
      list.push({
        address: i.address,
        bits: Math.max(bits, 16),
        wireless: /wifi|wireless|wi-fi|wlan|无线/i.test(name),
      });
    }
  }
  return list.sort((a, b) => Number(b.wireless) - Number(a.wireless));
}

export class PhonePair {
  constructor(handle, flow, network = () => allowedNetworks()[0], now = Date.now) {
    this.handle = handle;
    this.flow = flow;
    this.network = network;
    this.now = now;
    this.entry = null;
  }
  async start(owner) {
    this.cleanup();
    if (this.entry) {
      if (this.entry.owner !== owner) throw Error('BUSY');
      return this.info(owner);
    }
    const network = this.network();
    if (!network) throw Error('NO_WIFI');
    const { address, bits } = network;
    const subnet = new BlockList();
    subnet.addSubnet(address, bits, 'ipv4');
    const e = {
      address,
      owner,
      nonce: rand(),
      phone: rand(),
      deadline: this.now() + 120000,
      ip: null,
      subnet,
    };
    const srv = http.createServer({ maxHeaderSize: 8192, requestTimeout: 10000 }, (req, res) => {
      if (
        e !== this.entry ||
        !subnet.check(req.socket.remoteAddress, 'ipv4') ||
        this.now() >= e.deadline ||
        (e.ip && req.socket.remoteAddress !== e.ip)
      ) {
        res.writeHead(403, { Connection: 'close' });
        res.end();
        return;
      }
      this.handle(req, res, e);
    });
    e.server = srv;
    this.entry = e;
    srv.maxConnections = 12;
    srv.keepAliveTimeout = 4000;
    try {
      await new Promise((ok, fail) => {
        srv.once('error', fail);
        srv.listen(0, address, ok);
      });
      e.host = address + ':' + srv.address().port;
      srv.on('error', () => {
        if (this.entry === e) this.stop();
      });
      return this.info(owner);
    } catch {
      this.stop();
      throw Error('LISTEN');
    }
  }
  info(owner) {
    this.cleanup();
    const e = this.entry;
    if (!e) return { mode: 'off' };
    if (e.ip || e.owner !== owner || !e.host)
      return { mode: e.ip ? 'connected' : 'pending', left: Math.max(e.deadline - this.now(), 0) };
    return {
      mode: 'scan',
      left: Math.max(e.deadline - this.now(), 0),
      url: 'http://' + e.host + '/#pair=' + e.nonce,
    };
  }
  join(e, value, ip, sid) {
    if (e !== this.entry || e.ip || !e.nonce || value !== e.nonce || !e.host || e.deadline <= this.now())
      return false;
    e.ip = ip;
    e.sid = sid;
    e.nonce = null;
    e.cookie = 'fp_mobile=' + rand();
    e.deadline = this.now() + 900000;
    return true;
  }
  cleanup() {
    if (this.entry && this.now() >= this.entry.deadline) this.stop();
  }
  stop() {
    const e = this.entry;
    if (!e) return;
    this.entry = null;
    e.nonce = null;
    e.cookie = null;
    e.server.close();
    e.server.closeAllConnections();
    if (this.flow.active?.owner === e.phone && this.flow.active.stage !== 'issuing') this.flow.close();
  }
}
