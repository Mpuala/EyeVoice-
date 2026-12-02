(() => {
  'use strict';

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

  const messageText = $('#messageText');
  const messageCount = $('#messageCount');
  const suggestions = $('#word-suggestions');
  const toastElement = $('#appToast');
  const toast = bootstrap.Toast.getOrCreateInstance(toastElement, { delay: 2600 });

  let scanSpeed = 1600;
  let activeSuggestionIndex = 0;
  let suggestionWords = [];
  let lastSuggestionQuery = '';
  let personalWords = loadPersonalWords();
  let voiceList = [];
  let audioCtx = null;

  /* ============================================================
     Utilitários gerais
     ============================================================ */
  function notify(message) {
    $('#toastMessage').textContent = message;
    toast.show();
  }

  function beep(freq = 660, duration = 0.08) {
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.07, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + duration);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start();
      osc.stop(audioCtx.currentTime + duration);
    } catch (error) { /* sem áudio disponível: ignorar */ }
  }

  function loadPersonalWords() {
    try {
      const saved = JSON.parse(localStorage.getItem('eyevoice_personal_words') || '[]');
      return Array.isArray(saved) ? saved.filter(word => typeof word === 'string') : [];
    } catch {
      return [];
    }
  }

  function savePersonalWords() {
    localStorage.setItem('eyevoice_personal_words', JSON.stringify(personalWords));
  }

  function updateCount() {
    messageCount.textContent = `${messageText.value.length}/100`;
  }

  /* ============================================================
     Sugestões de palavras (dicionário local + Wikcionário)
     ============================================================ */
  function getCurrentWord() {
    const match = messageText.value.match(/([^\s]+)$/u);
    return match ? match[1] : '';
  }

  function replaceCurrentWord(word, addSpace = true) {
    const value = messageText.value;
    const match = value.match(/([^\s]+)$/u);
    const prefix = match ? value.slice(0, match.index) : value;
    messageText.value = (prefix + word + (addSpace ? ' ' : '')).slice(0, 100);
    updateCount();
    hideSuggestions();
    invalidateRows();
    messageText.focus();
  }

  function hideSuggestions() {
    suggestions.classList.add('d-none');
    suggestions.replaceChildren();
    suggestionWords = [];
    activeSuggestionIndex = 0;
    invalidateRows();
  }

  function showSuggestions(words) {
    suggestionWords = [...new Set(words.map(word => word.trim()).filter(Boolean))]
      .filter(word => word.toLocaleLowerCase('pt') !== getCurrentWord().toLocaleLowerCase('pt'))
      .slice(0, 7);
    suggestions.replaceChildren();

    if (!suggestionWords.length) {
      hideSuggestions();
      return;
    }

    suggestionWords.forEach((word, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'suggestion-option';
      button.setAttribute('role', 'option');
      button.textContent = word;
      button.addEventListener('click', () => replaceCurrentWord(word));
      suggestions.appendChild(button);
      if (index === 0) button.setAttribute('aria-selected', 'true');
    });
    suggestions.classList.remove('d-none');
    invalidateRows();
  }

  async function fetchOnlineSuggestions(query) {
    const endpoint = `https://pt.wiktionary.org/w/api.php?action=query&list=prefixsearch&pssearch=${encodeURIComponent(query)}&pslimit=10&format=json&origin=*`;
    try {
      const response = await fetch(endpoint, { headers: { Accept: 'application/json' } });
      if (!response.ok) throw new Error('Falha no dicionário online');
      const data = await response.json();
      return (data.query?.prefixsearch || [])
        .map(item => item.title)
        .filter(title => /^[\p{L}-]+$/u.test(title));
    } catch (error) {
      console.info('Dicionário online indisponível:', error.message);
      return [];
    }
  }

  let suggestionRequestId = 0;
  async function updateSuggestions() {
    const query = getCurrentWord().replace(/[.,!?;:]+$/u, '');
    if (query.length < 1) {
      hideSuggestions();
      return;
    }
    if (query === lastSuggestionQuery && !suggestions.classList.contains('d-none')) return;
    lastSuggestionQuery = query;
    const requestId = ++suggestionRequestId;

    const personal = personalWords.filter(word =>
      word.toLocaleLowerCase('pt').startsWith(query.toLocaleLowerCase('pt'))
    );
    showSuggestions(personal);

    const online = await fetchOnlineSuggestions(query);
    if (requestId !== suggestionRequestId) return;
    const combined = [...personal, ...online]
      .filter(word => word.toLocaleLowerCase('pt') !== query.toLocaleLowerCase('pt'));
    showSuggestions(combined);
  }

  function insertText(text) {
    const start = messageText.selectionStart ?? messageText.value.length;
    const end = messageText.selectionEnd ?? messageText.value.length;
    const value = messageText.value;
    messageText.value = (value.slice(0, start) + text + value.slice(end)).slice(0, 100);
    const cursor = Math.min(start + text.length, messageText.value.length);
    messageText.setSelectionRange(cursor, cursor);
    updateCount();
    updateSuggestions();
    invalidateRows();
  }

  /* ============================================================
     Síntese de voz
     ============================================================ */
  function speakMessage() {
    const text = messageText.value.trim();
    if (!text) {
      notify('Forme uma mensagem antes de a ouvir.');
      return;
    }
    if (!('speechSynthesis' in window)) {
      notify('Este navegador não suporta síntese de voz.');
      return;
    }
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = 'pt-PT';
    const selectedVoice = $('#voiceSelect').value;
    const voice = voiceList.find(item => item.name === selectedVoice);
    if (voice) utterance.voice = voice;
    utterance.rate = 0.9;
    utterance.onstart = () => { $('#speechStatus').textContent = 'A reproduzir mensagem'; };
    utterance.onend = () => { $('#speechStatus').textContent = 'Síntese de voz disponível'; };
    window.speechSynthesis.speak(utterance);
  }

  function loadVoices() {
    if (!('speechSynthesis' in window)) {
      $('#speechStatus').textContent = 'Voz não suportada';
      return;
    }
    voiceList = window.speechSynthesis.getVoices();
    const select = $('#voiceSelect');
    const previous = select.value;
    select.replaceChildren();
    const portuguese = voiceList.filter(voice => voice.lang.toLowerCase().startsWith('pt'));
    (portuguese.length ? portuguese : voiceList).forEach(voice => {
      const option = document.createElement('option');
      option.value = voice.name;
      option.textContent = `${voice.name} (${voice.lang})`;
      select.appendChild(option);
    });
    if (previous) select.value = previous;
  }

  function setMessage(phrase) {
    messageText.value = phrase.slice(0, 100);
    updateCount();
    hideSuggestions();
    invalidateRows();
    notify(`Mensagem selecionada: ${phrase}`);
  }

  /* ============================================================
     MOTOR DE VARREDURA EM LINHA (dois níveis)
     Nível 1 — linhas: a linha candidata é destacada com tracejado.
     Nível 2 — botões: dentro da linha escolhida, varre os botões.
     Piscada curta (Sim) seleciona; piscada dupla (Não) salta.
     ============================================================ */
  const scan = {
    running: false,
    level: 'row',            // 'row' | 'cell'
    rows: [],
    rowIndex: -1,
    cellIndex: -1,
    rowTimer: null,
    cellTimer: null,
    cellPassStarted: false
  };

  let rowCache = null;

  function rowVisible(el) {
    return Boolean(el) && !el.disabled && el.getClientRects().length > 0;
  }

  function groupByVisualRow(buttons) {
    const sorted = [...buttons].sort((a, b) =>
      a.getBoundingClientRect().top - b.getBoundingClientRect().top
    );
    const groups = [];
    for (const button of sorted) {
      const top = Math.round(button.getBoundingClientRect().top);
      const last = groups[groups.length - 1];
      if (last && Math.abs(last.top - top) <= 8) {
        last.items.push(button);
      } else {
        groups.push({ top, items: [button] });
      }
    }
    return groups.map(group => group.items);
  }

  function invalidateRows() {
    rowCache = null;
  }

  function collectRows(force = false) {
    if (rowCache && !force) return rowCache;
    const rows = [];

    const quick = $$('.quick-btn').filter(rowVisible);
    if (quick.length) rows.push({ label: 'Frases rápidas', items: quick });

    const speak = $('#speakBtn');
    if (rowVisible(speak)) rows.push({ label: 'Ouvir mensagem', items: [speak] });

    const tabs = $$('.category-btn').filter(rowVisible);
    if (tabs.length) rows.push({ label: 'Categorias', items: tabs });

    const keyboard = $('#keyboardArea');
    if (keyboard && !keyboard.classList.contains('d-none')) {
      const numbers = $$('.number-key').filter(rowVisible);
      if (numbers.length) rows.push({ label: 'Números', items: numbers });

      const letters = $$('.letter-key').filter(rowVisible);
      groupByVisualRow(letters).forEach(items => rows.push({ label: 'Letras', items }));

      const actions = $$('.action-btn').filter(rowVisible);
      if (actions.length) rows.push({ label: 'Ações da mensagem', items: actions });
    }

    const presets = $$('#phraseArea .preset-btn').filter(rowVisible);
    groupByVisualRow(presets).forEach(items => rows.push({ label: 'Frases e símbolos', items }));

    const suggestionsVisible = $$('#word-suggestions .suggestion-option').filter(rowVisible);
    if (suggestionsVisible.length) rows.push({ label: 'Sugestões de palavras', items: suggestionsVisible });

    const scanButton = $('#scanBtn');
    if (rowVisible(scanButton)) rows.push({ label: 'Controlos do varrimento', items: [scanButton] });

    rowCache = rows;
    return rows;
  }

  function rowInterval() {
    return scanSpeed;
  }

  function cellInterval() {
    return Math.max(850, Math.round(scanSpeed * 0.65));
  }

  function clearScanHighlights() {
    $$('.scan-active, .scan-row-active').forEach(el =>
      el.classList.remove('scan-active', 'scan-row-active')
    );
  }

  function highlightRow(row) {
    row.items.forEach(button => button.classList.add('scan-row-active'));
    row.items[0].scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
  }

  function highlightCell(button) {
    button.classList.add('scan-active');
    button.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
  }

  function setScanMode(text) {
    $('#scanMode').textContent = text;
  }

  function rowTick() {
    const rows = collectRows();
    if (!rows.length) return;
    clearScanHighlights();
    scan.rowIndex = (scan.rowIndex + 1) % rows.length;
    const row = rows[scan.rowIndex];
    highlightRow(row);
    setScanMode(`Linha ${scan.rowIndex + 1}/${rows.length}: ${row.label} — pisque para escolher`);
  }

  function enterCellLevel() {
    const rows = collectRows();
    const row = rows[scan.rowIndex];
    if (!row || !row.items.length) return;
    clearScanHighlights();
    window.clearInterval(scan.rowTimer);
    scan.level = 'cell';
    scan.cellIndex = -1;
    scan.cellPassStarted = false;
    beep(520, 0.07);
    setScanMode(`Linha «${row.label}»: a varrer ${row.items.length} botões…`);
    scan.cellTimer = window.setInterval(cellTick, cellInterval());
    cellTick();
  }

  function cellTick() {
    const rows = collectRows();
    const row = rows[scan.rowIndex];
    if (!row || !row.items.length) {
      exitCellLevel(true);
      return;
    }
    clearScanHighlights();
    scan.cellIndex = (scan.cellIndex + 1) % row.items.length;

    // Uma volta completa sem piscar: a linha não é necessária, avança-se.
    if (scan.cellIndex === 0 && scan.cellPassStarted) {
      exitCellLevel(true);
      return;
    }
    scan.cellPassStarted = true;
    highlightCell(row.items[scan.cellIndex]);
    setScanMode(`Botão ${scan.cellIndex + 1}/${row.items.length} da linha «${row.label}»`);
  }

  function exitCellLevel(advance) {
    window.clearInterval(scan.cellTimer);
    scan.cellTimer = null;
    scan.level = 'row';
    scan.cellIndex = -1;
    scan.cellPassStarted = false;
    clearScanHighlights();
    if (advance) beep(300, 0.06);
    scan.rowTimer = window.setInterval(rowTick, rowInterval());
    setScanMode('A varrer linhas…');
  }

  function activateCell() {
    const rows = collectRows();
    const row = rows[scan.rowIndex];
    const button = row && row.items[scan.cellIndex];
    window.clearInterval(scan.cellTimer);
    scan.cellTimer = null;
    clearScanHighlights();
    beep(760, 0.09);
    if (!button) return;

    const wasScanToggle = button.id === 'scanBtn';
    button.click();
    invalidateRows();

    // O botão "Pausar varrimento" já trata de parar tudo; não reiniciar.
    if (wasScanToggle) return;

    scan.level = 'row';
    scan.cellIndex = -1;
    scan.cellPassStarted = false;
    scan.rowTimer = window.setInterval(rowTick, rowInterval());
    setScanMode('Botão escolhido. A varrer linhas…');
  }

  function startScan() {
    if (scan.running) {
      stopScan();
      return;
    }
    scanSpeed = Number($('#scanSpeed').value) || 1600;
    invalidateRows();
    scan.running = true;
    scan.level = 'row';
    scan.rowIndex = -1;
    scan.cellIndex = -1;
    scan.cellPassStarted = false;
    $('#scanBtnLabel').textContent = 'Pausar varrimento';
    $('#systemStatus').textContent = 'Varrimento de linhas ativo';
    setScanMode('A varrer linhas…');
    scan.rowTimer = window.setInterval(rowTick, rowInterval());
    rowTick();
    notify('Varrimento de linhas iniciado. Piscada curta = escolher linha; piscada dupla = saltar.');
  }

  function stopScan() {
    window.clearInterval(scan.rowTimer);
    window.clearInterval(scan.cellTimer);
    scan.rowTimer = null;
    scan.cellTimer = null;
    scan.running = false;
    scan.level = 'row';
    scan.rowIndex = -1;
    scan.cellIndex = -1;
    scan.cellPassStarted = false;
    clearScanHighlights();
    $('#scanBtnLabel').textContent = 'Iniciar varrimento';
    $('#systemStatus').textContent = 'Sistema online';
    setScanMode('Varrimento parado');
  }

  /* ============================================================
     Resposta "Sim" / "Não".
     O teclado de demonstração usa as mesmas funções que um futuro
     detetor de piscadas deve chamar pela API pública:
       window.eyeVoiceBlink('yes' | 'no')
     ============================================================ */
  function setEyeStatus(text, active) {
    const dot = $('#eyeStatusDot');
    dot.classList.toggle('active', Boolean(active));
    $('#eyeStatus').textContent = text;
  }

  function markBlink(text, yes) {
    const el = $('#lastBlink');
    el.textContent = text;
    el.className = yes ? 'blink-yes' : 'blink-no';
    setEyeStatus(yes ? 'Sim (piscada)' : 'Não (piscada dupla)', yes);
  }

  function onBlinkYes() {
    markBlink('Sim (piscada)', true);
    if (!scan.running) {
      startScan();
      return;
    }
    if (scan.level === 'row') enterCellLevel();
    else activateCell();
  }

  function onBlinkNo() {
    if (!scan.running) return;
    markBlink('Não (piscada dupla)', false);
    beep(240, 0.08);
    if (scan.level === 'cell') {
      exitCellLevel(true);
      return;
    }
    clearScanHighlights();
    const rows = collectRows();
    if (!rows.length) return;
    scan.rowIndex = (scan.rowIndex + 1) % rows.length;
    highlightRow(rows[scan.rowIndex]);
    setScanMode(`Linha saltada. Nova linha ${scan.rowIndex + 1}/${rows.length}: ${rows[scan.rowIndex].label}`);
  }

  /* ============================================================
     Categorias e grelhas de frases
     ============================================================ */
  function renderCategory(category) {
    const keyboard = $('#keyboardArea');
    const phraseArea = $('#phraseArea');
    const numberRow = $('#numberRow');
    const letterGrid = $('#letterGrid');

    $$('.category-btn').forEach(button => {
      const selected = button.dataset.category === category;
      button.classList.toggle('active', selected);
      button.setAttribute('aria-selected', String(selected));
    });

    if (category === 'letras') {
      keyboard.classList.remove('d-none');
      numberRow.classList.remove('d-none');
      letterGrid.classList.remove('d-none');
      phraseArea.classList.add('d-none');
      invalidateRows();
      return;
    }

    keyboard.classList.remove('d-none');
    numberRow.classList.add('d-none');
    letterGrid.classList.add('d-none');
    phraseArea.classList.remove('d-none');
    phraseArea.replaceChildren();

    let items = [];
    if (category === 'frases') {
      items = [
        ['Quero água.', 'Quero água.'], ['Quero comida.', 'Quero comida.'],
        ['Estou com dor.', 'Estou com dor.'], ['Preciso de ajuda.', 'Preciso de ajuda.'],
        ['Estou confortável.', 'Estou confortável.'], ['Obrigado/a.', 'Obrigado/a.'],
        ['Quero descansar.', 'Quero descansar.'], ['Quero falar com alguém.', 'Quero falar com alguém.']
      ];
    } else if (category === 'simbolos') {
      items = [
        ['?', '?'], ['!', '!'], ['.', '.'], [',', ','],
        ['🙂 Estou bem.', 'Estou bem.'], ['❤️ Gosto de ti.', 'Gosto de ti.']
      ];
    } else {
      const favorites = JSON.parse(localStorage.getItem('eyevoice_favorites') || '[]');
      items = favorites.map(phrase => [phrase, phrase]);
      if (!items.length) items = [['Adicionar favorito atual', '']];
    }

    items.forEach(([label, phrase]) => {
      const button = document.createElement('button');
      button.className = 'preset-btn';
      button.type = 'button';
      button.textContent = label;
      button.addEventListener('click', () => {
        if (!phrase) {
          const current = messageText.value.trim();
          if (current) {
            const favorites = JSON.parse(localStorage.getItem('eyevoice_favorites') || '[]');
            if (!favorites.includes(current)) favorites.push(current);
            localStorage.setItem('eyevoice_favorites', JSON.stringify(favorites));
            notify('Mensagem adicionada aos favoritos.');
            renderCategory('favoritos');
          } else {
            notify('Escreva uma mensagem e depois abra Favoritos para a guardar.');
          }
        } else if (category === 'simbolos' && phrase.length === 1) {
          insertText(phrase);
          messageText.focus();
        } else {
          setMessage(phrase);
        }
        invalidateRows();
      });
      phraseArea.appendChild(button);
    });
    invalidateRows();
  }

  /* ============================================================
     Ligação dos controlos
     ============================================================ */
  $$('.quick-btn').forEach(button =>
    button.addEventListener('click', () => setMessage(button.dataset.phrase))
  );

  $$('.letter-key').forEach(button => button.addEventListener('click', () => {
    insertText(button.dataset.value);
    messageText.focus();
  }));

  $$('.number-key').forEach(button => button.addEventListener('click', () => {
    insertText(button.dataset.value);
    messageText.focus();
  }));

  $('#backBtn').addEventListener('click', () => {
    const start = messageText.selectionStart ?? messageText.value.length;
    const end = messageText.selectionEnd ?? start;
    if (start !== end) {
      messageText.setRangeText('', start, end, 'start');
    } else if (start > 0) {
      messageText.setRangeText('', start - 1, start, 'start');
    }
    updateCount();
    updateSuggestions();
    invalidateRows();
    messageText.focus();
  });

  $('#clearBtn').addEventListener('click', () => {
    messageText.value = '';
    updateCount();
    hideSuggestions();
    lastSuggestionQuery = '';
    invalidateRows();
    messageText.focus();
  });

  $('#spaceBtn').addEventListener('click', () => {
    insertText(' ');
    hideSuggestions();
    lastSuggestionQuery = '';
    messageText.focus();
  });

  $('#confirmBtn').addEventListener('click', speakMessage);
  $('#speakBtn').addEventListener('click', speakMessage);
  $('#scanBtn').addEventListener('click', startScan);

  /* Botões flutuantes (télemovel / toque): Sim e Não. */
  $('#floatYesBtn').addEventListener('click', onBlinkYes);
  $('#floatNoBtn').addEventListener('click', onBlinkNo);

  $('#minimizeHelpBtn').addEventListener('click', () => {
    $('#helpPanel').classList.toggle('d-none');
    $('#minimizeHelpBtn').innerHTML = $('#helpPanel').classList.contains('d-none')
      ? '<i class="bi bi-layout-sidebar-inset"></i>'
      : '<i class="bi bi-layout-sidebar-inset-reverse"></i>';
    invalidateRows();
  });

  $$('.category-btn').forEach(button =>
    button.addEventListener('click', () => renderCategory(button.dataset.category))
  );

  messageText.addEventListener('input', () => {
    updateCount();
    lastSuggestionQuery = '';
    updateSuggestions();
  });

  messageText.addEventListener('keydown', event => {
    if (!suggestions.classList.contains('d-none') && suggestionWords.length) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        activeSuggestionIndex = (activeSuggestionIndex + 1) % suggestionWords.length;
        $$('.suggestion-option').forEach((button, index) =>
          button.setAttribute('aria-selected', String(index === activeSuggestionIndex))
        );
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        activeSuggestionIndex = (activeSuggestionIndex - 1 + suggestionWords.length) % suggestionWords.length;
        $$('.suggestion-option').forEach((button, index) =>
          button.setAttribute('aria-selected', String(index === activeSuggestionIndex))
        );
        return;
      }
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        replaceCurrentWord(suggestionWords[activeSuggestionIndex]);
        return;
      }
      if (event.key === 'Escape') hideSuggestions();
    }
  });

  $('#scanSpeed').addEventListener('input', event => {
    scanSpeed = Number(event.target.value);
    $('#scanSpeedValue').textContent =
      `${(scanSpeed / 1000).toLocaleString('pt-PT', { maximumFractionDigits: 1 })} s`;
    if (scan.rowTimer) {
      window.clearInterval(scan.rowTimer);
      scan.rowTimer = window.setInterval(rowTick, rowInterval());
    }
    if (scan.cellTimer) {
      window.clearInterval(scan.cellTimer);
      scan.cellTimer = window.setInterval(cellTick, cellInterval());
    }
  });

  $('#blinkThreshold').addEventListener('input', event => {
    const value = Number(event.target.value);
    $('#blinkThresholdValue').textContent = value.toFixed(2).replace('.', ',');
    localStorage.setItem('eyevoice_blink_threshold', String(value));
  });

  $('#addWordBtn').addEventListener('click', () => {
    const input = $('#customWord');
    const word = input.value.trim();
    if (!word) {
      notify('Escreva uma palavra antes de adicionar.');
      return;
    }
    if (!personalWords.some(saved => saved.toLocaleLowerCase('pt') === word.toLocaleLowerCase('pt'))) {
      personalWords.push(word);
      savePersonalWords();
    }
    input.value = '';
    notify(`“${word}” foi adicionada ao dicionário deste dispositivo.`);
  });

  /* Teclado físico: Enter = piscada (Sim), Esc = piscada dupla (Não). */
  document.addEventListener('keydown', event => {
    if (event.target.matches('textarea,input,select') ||
        event.ctrlKey || event.altKey || event.metaKey) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      onBlinkYes();
    } else if (event.key === 'Escape' && scan.running) {
      event.preventDefault();
      onBlinkNo();
    }
  });

  window.addEventListener('beforeunload', () => {
    if (scan.rowTimer) window.clearInterval(scan.rowTimer);
    if (scan.cellTimer) window.clearInterval(scan.cellTimer);
  });

  /* ============================================================
     API pública para integração futura da deteção de piscadas.
     Um módulo de visão no navegador (p. ex. MediaPipe Tasks Vision)
     apenas precisa de chamar:
       eyeVoiceBlink('yes')  // piscada curta  -> Sim / escolher
       eyeVoiceBlink('no')   // piscada dupla  -> Não / saltar
     ============================================================ */
  window.eyeVoiceBlink = {
    yes: onBlinkYes,
    no: onBlinkNo,
    start: startScan,
    stop: stopScan
  };

  /* Inicialização */
  const savedThreshold = Number(localStorage.getItem('eyevoice_blink_threshold'));
  if (savedThreshold) {
    $('#blinkThreshold').value = savedThreshold;
    $('#blinkThresholdValue').textContent = savedThreshold.toFixed(2).replace('.', ',');
  }

  updateCount();
  loadVoices();
  if ('speechSynthesis' in window) window.speechSynthesis.onvoiceschanged = loadVoices;
  renderCategory('letras');
})();