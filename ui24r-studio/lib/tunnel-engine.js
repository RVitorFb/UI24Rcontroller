'use strict';

const fs = require('fs');
const path = require('path');
const { execFile, execFileSync } = require('child_process');
const { EventEmitter } = require('events');

/**
 * TunnelEngine (Tailscale Funnel):
 * Gera um link HTTPS 100% FIXO, gratuito e oficial (https://<pc>.tailXXXX.ts.net)
 * com reconexão automática, zero tela de aviso e baixíssimo uso de recursos.
 */
class TunnelEngine extends EventEmitter {
  constructor({ rootDir } = {}) {
    super();
    this.rootDir = rootDir || __dirname;
    this._cachedBin = null;
    this._refreshPromise = null;
    this.state = {
      status: 'stopped', // 'stopped' | 'starting' | 'running' | 'needs_login' | 'needs_funnel' | 'not_installed' | 'error'
      provider: 'tailscale',
      installed: false,
      loggedIn: false,
      dnsName: null,
      tailscaleIp: null,
      url: null,
      vpnUrl: null,
      enableFunnelUrl: null,
      error: null
    };
  }

  _resolveTailscale() {
    if (this._cachedBin && fs.existsSync(this._cachedBin)) return this._cachedBin;
    this._cachedBin = null;
    if (process.platform === 'win32') {
      const candidates = [
        path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Tailscale', 'tailscale.exe'),
        path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Tailscale', 'tailscale.exe')
      ];
      for (const c of candidates) {
        if (fs.existsSync(c)) {
          this._cachedBin = c;
          return c;
        }
      }
    }
    try {
      const cmd = process.platform === 'win32' ? 'where.exe' : 'which';
      const out = execFileSync(cmd, ['tailscale'], {
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
        timeout: 3000
      }).toString('utf8').trim();
      const first = out.split(/\r?\n/)[0];
      if (first && fs.existsSync(first)) {
        this._cachedBin = first;
        return first;
      }
    } catch {}
    return null;
  }

  _extractLoginUrl(text) {
    const clean = String(text || '').replace(/\x1b\[[0-9;]*m/g, '');
    const m = /https:\/\/login\.tailscale\.com\/[^\s]+/i.exec(clean);
    if (!m) return null;
    return m[0].replace(/[.,;)'"\]]+$/, '');
  }

  _runTs(args, timeoutMs = 12000) {
    const bin = this._resolveTailscale();
    if (!bin) return Promise.reject(new Error('Tailscale não está instalado neste PC'));
    return new Promise((resolve, reject) => {
      execFile(bin, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout, stderr) => {
        const out = String(stdout || '');
        const errTxt = String(stderr || '');
        if (err) {
          const e = new Error((errTxt || out || err.message).trim());
          e.stdout = out;
          e.stderr = errTxt;
          return reject(e);
        }
        resolve({ stdout: out, stderr: errTxt });
      });
    });
  }

  getState() {
    return { ...this.state };
  }

  _setState(patch) {
    this.state = { ...this.state, ...patch };
    this.emit('update', this.getState());
    return this.getState();
  }

  async refreshStatus(localPort = 8080) {
    if (this._refreshPromise) return this._refreshPromise;
    this._refreshPromise = this._doRefreshStatus(localPort).finally(() => {
      this._refreshPromise = null;
    });
    return this._refreshPromise;
  }

  async _doRefreshStatus(localPort = 8080) {
    const bin = this._resolveTailscale();
    if (!bin) {
      return this._setState({
        status: 'not_installed',
        installed: false,
        loggedIn: false,
        dnsName: null,
        tailscaleIp: null,
        url: null,
        vpnUrl: null,
        enableFunnelUrl: null,
        error: null
      });
    }

    let tsStatus = null;
    try {
      const { stdout } = await this._runTs(['status', '--json'], 6000);
      tsStatus = JSON.parse(stdout);
    } catch (err) {
      return this._setState({
        status: 'error',
        installed: true,
        loggedIn: false,
        error: `Tailscale instalado, mas o serviço não respondeu: ${err.message}`
      });
    }

    const backendState = tsStatus.BackendState || '';
    const self = tsStatus.Self || {};
    const dnsName = String(self.DNSName || '').replace(/\.$/, '') || null;
    const ips = Array.isArray(self.TailscaleIPs) ? self.TailscaleIPs : [];
    const ipv4 = ips.find((ip) => /^\d+\.\d+\.\d+\.\d+$/.test(ip)) || ips[0] || null;
    const loggedIn = backendState === 'Running' && Boolean(dnsName);

    if (!loggedIn) {
      return this._setState({
        status: 'needs_login',
        installed: true,
        loggedIn: false,
        dnsName: null,
        tailscaleIp: ipv4,
        url: null,
        vpnUrl: null,
        enableFunnelUrl: tsStatus.AuthURL || null,
        error: null
      });
    }

    // Verifica se o Funnel já está ativo (tailscale funnel status --json) apontando para localPort
    let funnelActive = false;
    try {
      const { stdout } = await this._runTs(['funnel', 'status', '--json'], 6000);
      const fsJson = JSON.parse(stdout || '{}');
      const allow = fsJson.AllowFunnel || {};
      const web = fsJson.Web || {};
      const hasAllow = Object.values(allow).some((v) => v === true);
      if (hasAllow && Object.keys(web).length > 0) {
        const portSuffix = `:${localPort}`;
        const matchesPort = Object.values(web).some((entry) => {
          const handlers = (entry && entry.Handlers) || {};
          return Object.values(handlers).some((h) => {
            const p = String((h && h.Proxy) || '');
            return p.endsWith(portSuffix) || p.includes(`${portSuffix}/`);
          });
        });
        funnelActive = matchesPort || Object.values(web).every((e) => !e || !e.Handlers);
      }
    } catch {}

    const publicUrl = `https://${dnsName}`;
    const vpnUrl = ipv4 ? `http://${ipv4}:${localPort}` : null;

    return this._setState({
      status: funnelActive ? 'running' : 'stopped',
      installed: true,
      loggedIn: true,
      dnsName,
      tailscaleIp: ipv4,
      url: funnelActive ? publicUrl : null,
      vpnUrl,
      enableFunnelUrl: funnelActive ? null : this.state.enableFunnelUrl,
      error: null
    });
  }

  async start(localPort = 8080) {
    const cur = await this.refreshStatus(localPort);
    if (!cur.installed) {
      throw new Error('Tailscale não está instalado neste PC. Instale o Tailscale primeiro.');
    }
    if (!cur.loggedIn) {
      throw new Error('Abra o Tailscale no PC e faça login na sua conta antes de ativar.');
    }

    this._setState({ status: 'starting', error: null, enableFunnelUrl: null });

    try {
      const { stdout, stderr } = await this._runTs(['funnel', '--bg', String(localPort)], 15000);
      const combined = `${stdout}\n${stderr}`;
      const loginUrl = this._extractLoginUrl(combined);
      if (loginUrl) {
        this._setState({
          status: 'needs_funnel',
          enableFunnelUrl: loginUrl,
          error: 'Ative o recurso "Funnel" na sua conta Tailscale pelo link abaixo (leva 1 clique) e tente novamente.'
        });
        return this.getState();
      }
      return await this.refreshStatus(localPort);
    } catch (err) {
      const combined = `${err.stdout || ''}\n${err.stderr || ''}\n${err.message || ''}`;
      const loginUrl = this._extractLoginUrl(combined);
      if (loginUrl) {
        this._setState({
          status: 'needs_funnel',
          enableFunnelUrl: loginUrl,
          error: 'Clique no botão azul abaixo para liberar o Funnel na sua conta Tailscale (só precisa fazer 1 vez) e depois clique em ATIVAR novamente.'
        });
        return this.getState();
      }
      this._setState({ status: 'error', error: err.message });
      throw err;
    }
  }

  async stop(localPort = 8080) {
    const bin = this._resolveTailscale();
    if (!bin) return this.getState();
    try {
      await this._runTs(['funnel', '--https=443', 'off'], 10000);
    } catch {
      try {
        await this._runTs(['funnel', 'off'], 10000);
      } catch {
        try { await this._runTs(['serve', 'reset'], 10000); } catch {}
      }
    }
    return await this.refreshStatus(localPort);
  }
}

module.exports = { TunnelEngine };
