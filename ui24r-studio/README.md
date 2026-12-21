# Ui24R Studio — Integração Nativa

Versão aprimorada da própria interface da **Soundcraft Ui24R** (uso pessoal), rodando via servidor local em **Node.js puro** (zero dependências externas) sem alterar o firmware da mesa — mantendo **100% das telas originais** em Português (PT-BR).

---

## Como iniciar

- **Manual:** duplo clique em **`INICIAR-UI24R-STUDIO.bat`**, ou `node server.js` dentro de `ui24r-studio/`.
- **Início automático no Windows (PC da igreja):** duplo clique em **`ATIVAR-INICIO-AUTOMATICO.bat`** (roda em segundo plano sem janela preta, com log em `data/server.log`). Para desativar, execute **`DESATIVAR-INICIO-AUTOMATICO.bat`**.
- **Acesso local:** `http://localhost:8080/mixer.html` no PC, ou `http://<IP-DO-PC>:8080/mixer.html` em tablets/celulares no Wi-Fi.
- **Acesso remoto (mixar de casa):** configure senha e ative o **Tailscale Funnel** (link HTTPS 100% fixo) em `CONFIG. → REDE`.

---

## Recursos integrados nas telas originais

1. **Mute Groups Endereçáveis (`MUTES` + Barra Lateral Azul)**
   - Na tela **`MUTES`**, escolha os destinos (**MASTER PA** + qualquer combinação dos **10 Auxes**) para cada um dos 6 Mute Groups.
   - Contagem de referência entre grupos sobrepostos e desmute limpo ao desligar o último grupo ativo.
2. **Presets de Canal, Main (PA) e Aux sem bug da CPU (`PRESETS` / `SALVAR` → `USER`)**
   - Salvos no PC em `data/studio-config.json` (corrigindo o bug dos presets de volume da mesa).
   - Salvam e carregam **apenas níveis de fader/pan/processamento** — nunca sobrescrevem o estado de **Mute**.
3. **Talkback Auto-Ducking por Aux (`CONFIG. → DUCKING`)**
   - Suporta múltiplos canais gatilho simultâneos (leitura pré-fader) com configuração independente por Aux e proteção contra eco da mesa real.
4. **Barra Lateral Azul Limpa e Completa**
   - `PRESETS`, `SALVAR`, `DUCK`, `BACKUP`, `FX MASTERS`, `MUTAR FX`, `TAP TEMPO` (modal grande + digitação de BPM), `DIM PA`, `● REC`, `BAIXAR SOM` e `MUTE SUAVE` (sincronizados no servidor entre todos os aparelhos), atalhos rápidos do canal (`EQ / GATE / COMP / AUX`) e **Microfone VIP Fixo** com controles independentes de **PA** e **LIVE**.
5. **Barra Superior Nativa + Painel Rápido Retrato**
   - Botão direto **MIX LIVE**, Mini-HUD LED da Live (alertas de Clip/Silêncio), Zoom exato por canal inteiro (`− / % / +`), Tela Cheia, Perfil ativo, indicador de acesso remoto, Ping em tempo real e **Relógio Digital Espelhado**.
   - **Painel Rápido Retrato** (opcional por aparelho em `CONFIG. → STUDIO → TELA & DESEMPENHO`): atalhos de VIP, Mute Groups, FX/Controles e Presets (PA e LIVE) ao segurar o celular em pé.
6. **Perfis de Usuário + Modo Músico Limpo + QR Code (`CONFIG. → PERFIS`)**
   - Permissões combináveis com enforcement e autenticação no servidor, PIN opcional, ordem personalizada de canais no Modo Músico e **QR Code offline** em 1 clique.
7. **Segurança & Portabilidade (`CONFIG. → STUDIO` e `CONFIG. → REDE`)**
   - Confirmação para `Mutar Tudo`, `+48V` e `Load Snapshot`, trava do Master PA (1s), trava independente de cada **Master Aux** direto na tela `AUX SENDS`, **Backup em 1 clique**, escrita atômica com `.bak` de recuperação e **Exportar / Importar Tudo** em 1 arquivo JSON.

---

## Testes automatizados

```powershell
node tests/run-tests.js
```
