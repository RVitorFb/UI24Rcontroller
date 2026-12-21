# Ui24R Offline Mixer — Multitrack Studio (Zero-Servidor)

Aplicativo **100% independente** para mixar, equalizar e testar gravações multitrack da **Soundcraft Ui24R** em casa, **sem precisar rodar servidor Node.js** e sem mexer no sistema da igreja (`ui24r-studio/`).

## Como abrir (sem janela CMD)
Dê dois cliques em **`ABRIR-MIXER-OFFLINE.vbs`** (ou crie um atalho dele na Área de Trabalho).  
Ele abre direto em janela de aplicativo (Edge/Chrome `--app`), em tela maximizada, sem barra de endereço e sem abrir prompt de comando.

## Passo a passo para mixar em casa
1. **Carregar a configuração atual da mesa (opcional):**  
   O app já abre pré-carregado com os canais, nomes, cores, EQ, Comp, Gate, Auxes e FX da sua igreja.  
   Se tiver um backup mais recente da mesa, clique em **`CARREGAR MIX`** na barra inferior e escolha o arquivo `ui24r-backup_*.json` (ou snapshot `.json` exportado da Ui24R).
2. **Carregar as faixas Multitrack do culto:**  
   Clique em **`MULTITRACKS`** na barra inferior → **`ABRIR PASTA`** (ou arraste os arquivos `.wav`/`.mp3`/`.flac` gravados no pendrive da Ui24R).  
   - O mapeamento identifica automaticamente `01.wav..24.wav` ou nomes dos canais (`Bumbo`, `Caixa`, `Pastor`...). Você pode trocar qualquer canal na tabela.
   - Quer testar agora mesmo sem nenhum WAV? Clique em **`BANDA TESTE`** dentro de `MULTITRACKS`!
3. **Ouvir e Mixar com DSP real da Ui24R:**  
   - Aperte **`▶ PLAY`** (ou **Barra de Espaço**) para tocar todas as faixas sincronizadas.
   - Use **A / B / LOOP** para repetir um refrão ou trecho de fala enquanto equaliza e comprime.
   - Em **`ESCUTA`** (barra inferior), escolha se o seu fone de ouvido vai escutar o **PA (MAIN L+R)**, a **LIVE (AUX 9+10 Estéreo)** ou qualquer **AUX 1..10** — ou aperte **SOLO** em qualquer canal para ouvi-lo isolado!
   - Todos os medidores **VU**, barra laranja de compressão (**GR**), LED de **Gate** e **RTA em tempo real** no EQ respondem ao áudio real das multitracks.
   - Para reduzir travamentos, o modo offline limita o trabalho de animação a 30 Hz e a tela a até 15 FPS; desativa sombras de texto e marcadores VU de pico/ghost, mantendo o áudio e o medidor principal ativos.
   - Se os medidores mexerem mas não houver som, clique em **🔊** na barra inferior → **SELECIONAR DISPOSITIVO** para autorizar e escolher a saída (por exemplo, VB-Audio Cable B); depois use **TOCAR SOM DE TESTE**. O diagnóstico acompanha o sinal em tempo real.
4. **Levar a mix pronta de volta para a igreja:**  
   Clique em **`SALVAR P/ MESA`** para baixar um arquivo `ui24r-backup_..._offline-mix.json` 100% compatível com o **Ui24R Studio** da igreja.

## O que é processado em áudio real
- **Canais 1–24, Line In L/R, Player L/R:** Trim de ganho relativo (delta dB), Polaridade (Ø), Delay de entrada, HPF/LPF, EQ Paramétrico 4 bandas (+ EasyEQ) e De-esser, Noise Gate real, Compressor dbx-style + Makeup Gain, Fader com curva exata `VtoLIN` da Ui24R, Pan, Mute/Mute Groups/VCA/Force Unmute e Solo.
- **6 Subgrupos, 10 Auxes (com GEQ 31 bandas + Compressor), 4 FX (Reverb, Delay com Tap Tempo BPM, Chorus e Room) e Master (GEQ 31 bandas + Compressor + DIM -20 dB + Limiter de segurança).**
