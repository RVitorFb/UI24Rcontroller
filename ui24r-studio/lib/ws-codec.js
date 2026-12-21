'use strict';

const crypto = require('crypto');
const http = require('http');
const { EventEmitter } = require('events');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

/**
 * Codifica um frame WebSocket RFC 6455.
 * @param {string|Buffer} data
 * @param {number} opcode 1=text, 2=binary, 8=close, 9=ping, 10=pong
 * @param {boolean} mask true para frames enviados de cliente -> servidor
 */
function encodeFrame(data, opcode = 0x1, mask = false) {
  const payload = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
  const len = payload.length;
  let headerLen = 2;
  if (len >= 126 && len <= 65535) headerLen = 4;
  else if (len > 65535) headerLen = 10;

  const maskLen = mask ? 4 : 0;
  const frame = Buffer.allocUnsafe(headerLen + maskLen + len);
  frame[0] = 0x80 | (opcode & 0x0f);

  const maskBit = mask ? 0x80 : 0x00;
  let offset = 2;
  if (len < 126) {
    frame[1] = maskBit | len;
  } else if (len <= 65535) {
    frame[1] = maskBit | 126;
    frame.writeUInt16BE(len, 2);
    offset = 4;
  } else {
    frame[1] = maskBit | 127;
    frame.writeBigUInt64BE(BigInt(len), 2);
    offset = 10;
  }

  if (mask) {
    const maskKey = crypto.randomBytes(4);
    maskKey.copy(frame, offset);
    offset += 4;
    for (let i = 0; i < len; i++) {
      frame[offset + i] = payload[i] ^ maskKey[i & 3];
    }
  } else {
    payload.copy(frame, offset);
  }
  return frame;
}

/**
 * Conexão WebSocket bidirecional sobre um net.Socket (servidor ou cliente).
 */
const MAX_FRAME_BYTES = 16 * 1024 * 1024;

class WsConnection extends EventEmitter {
  constructor(socket, { isClient = false, head = null } = {}) {
    super();
    this.socket = socket;
    this.isClient = isClient;
    this.closed = false;
    this.buffer = Buffer.alloc(0);
    this.fragOpcode = null;
    this.fragChunks = [];
    this.fragBytes = 0;

    // Pausa o socket antes de anexar listeners para garantir ordem estrita (head antes de pacotes futuros)
    // e dar tempo ao chamador de registrar ws.on('message') no mesmo tick!
    try { socket.pause(); } catch {}
    try { socket.setNoDelay(true); } catch {}
    try { socket.setTimeout(0); } catch {}
    try { socket.setKeepAlive(true, 15000); } catch {}

    socket.on('data', (chunk) => this._onData(chunk));
    socket.on('close', () => this._handleClose());
    socket.on('end', () => this._handleClose());
    socket.on('error', (err) => {
      if (!this.closed && this.listenerCount('error') > 0) this.emit('error', err);
      this._handleClose();
    });

    setImmediate(() => {
      if (this.closed) return;
      if (head && head.length > 0) {
        this._onData(head);
      }
      if (!this.closed && !socket.destroyed) {
        try { socket.resume(); } catch {}
      }
    });
  }

  send(text) {
    if (this.closed || this.socket.destroyed) return false;
    try {
      this.socket.write(encodeFrame(text, 0x1, this.isClient));
      return true;
    } catch {
      return false;
    }
  }

  ping(payload = '') {
    if (this.closed || this.socket.destroyed) return;
    try {
      this.socket.write(encodeFrame(payload, 0x9, this.isClient));
    } catch {}
  }

  pong(payload = '') {
    if (this.closed || this.socket.destroyed) return;
    try {
      this.socket.write(encodeFrame(payload, 0xa, this.isClient));
    } catch {}
  }

  close(code = 1000) {
    if (this.closed) return;
    try {
      const buf = Buffer.allocUnsafe(2);
      buf.writeUInt16BE(code, 0);
      this.socket.write(encodeFrame(buf, 0x8, this.isClient));
    } catch {}
    try {
      this.socket.end();
    } catch {}
    const sock = this.socket;
    setTimeout(() => {
      try { if (!sock.destroyed) sock.destroy(); } catch {}
    }, 2000).unref();
    this._handleClose();
  }

  _handleClose() {
    if (this.closed) return;
    this.closed = true;
    this.buffer = Buffer.alloc(0);
    this.fragChunks = [];
    this.fragOpcode = null;
    this.fragBytes = 0;
    this.emit('close');
  }

  _onData(chunk) {
    if (this.closed || !chunk || chunk.length === 0) return;
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;

    while (!this.closed && this.buffer.length >= 2) {
      const b0 = this.buffer[0];
      const b1 = this.buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this.buffer.length < 4) return;
        payloadLen = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.buffer.length < 10) return;
        const bigLen = this.buffer.readBigUInt64BE(2);
        if (bigLen > BigInt(16 * 1024 * 1024)) {
          this.close(1009);
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      const maskOffset = offset;
      if (masked) offset += 4;
      if (this.buffer.length < offset + payloadLen) return;

      let payload = Buffer.allocUnsafe(payloadLen);
      this.buffer.copy(payload, 0, offset, offset + payloadLen);
      if (masked) {
        const m0 = this.buffer[maskOffset];
        const m1 = this.buffer[maskOffset + 1];
        const m2 = this.buffer[maskOffset + 2];
        const m3 = this.buffer[maskOffset + 3];
        for (let i = 0; i < payloadLen; i++) {
          payload[i] ^= i % 4 === 0 ? m0 : i % 4 === 1 ? m1 : i % 4 === 2 ? m2 : m3;
        }
      }

      this.buffer = this.buffer.subarray(offset + payloadLen);

      if (opcode === 0x8) {
        this.close(1000);
        return;
      }
      if (opcode === 0x9) {
        this.pong(payload);
        continue;
      }
      if (opcode === 0xa) {
        this.emit('pong', payload);
        continue;
      }

      if (opcode === 0x0) {
        // Continuation frame
        if (this.fragOpcode === null) {
          this.close(1002);
          return;
        }
        this.fragBytes += payload.length;
        if (this.fragBytes > MAX_FRAME_BYTES) {
          this.close(1009);
          return;
        }
        this.fragChunks.push(payload);
        if (fin) {
          const full = Buffer.concat(this.fragChunks);
          const op = this.fragOpcode;
          this.fragChunks = [];
          this.fragOpcode = null;
          this.fragBytes = 0;
          this._dispatch(op, full);
        }
      } else if (fin) {
        this._dispatch(opcode, payload);
      } else {
        this.fragOpcode = opcode;
        this.fragChunks = [payload];
        this.fragBytes = payload.length;
        if (this.fragBytes > MAX_FRAME_BYTES) {
          this.close(1009);
          return;
        }
      }
    }
  }

  _dispatch(opcode, payload) {
    if (opcode === 0x1) {
      this.emit('message', payload.toString('utf8'));
    } else if (opcode === 0x2) {
      this.emit('binary', payload);
    }
  }
}

/**
 * Aceita um HTTP Upgrade para WebSocket no servidor.
 */
function acceptWebSocket(req, socket, head) {
  socket.on('error', () => {});
  const key = req.headers['sec-websocket-key'];
  if (!key) {
    try { socket.write('HTTP/1.1 400 Bad Request\r\n\r\n'); } catch {}
    try { socket.destroy(); } catch {}
    return null;
  }
  const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
  const headers = [
    'HTTP/1.1 101 Switching Protocols',
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Accept: ${accept}`,
    '\r\n'
  ];
  try {
    socket.write(headers.join('\r\n'));
  } catch {
    try { socket.destroy(); } catch {}
    return null;
  }

  return new WsConnection(socket, { isClient: false, head });
}

/**
 * Conecta como cliente WebSocket a um servidor remoto ws://host:port/path.
 */
function connectWebSocket(urlStr, { timeoutMs = 5000 } = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr.replace(/^ws:/, 'http:'));
    const wsKey = crypto.randomBytes(16).toString('base64');
    const req = http.request({
      hostname: parsed.hostname,
      port: parsed.port || 80,
      path: parsed.pathname + parsed.search,
      method: 'GET',
      timeout: timeoutMs,
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': wsKey,
        Origin: `http://${parsed.host}`
      }
    });

    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      try { req.destroy(); } catch {}
      reject(err);
    };

    req.on('upgrade', (res, socket, head) => {
      const expected = crypto.createHash('sha1').update(wsKey + WS_GUID).digest('base64');
      if (res.headers['sec-websocket-accept'] !== expected) {
        socket.destroy();
        return fail(new Error('Invalid Sec-WebSocket-Accept'));
      }
      settled = true;
      const ws = new WsConnection(socket, { isClient: true, head });
      resolve(ws);
    });

    req.on('response', (res) => {
      fail(new Error(`Unexpected HTTP status ${res.statusCode} during WS upgrade`));
    });
    req.on('timeout', () => fail(new Error('WebSocket connect timeout')));
    req.on('error', fail);
    req.end();
  });
}

module.exports = {
  encodeFrame,
  WsConnection,
  acceptWebSocket,
  connectWebSocket
};
