// AutoSummarize content script
// Listens for text selection and summarizes with Chrome Prompt API (Gemini Nano).
// Debounces to avoid too many calls. Shows floating bubble near selection.

(function () {
  const MIN_CHARS = 30;               // minimum selection size to trigger
  const DEBOUNCE_MS = 600;           // debounce after selection
  const MAX_SUMMARY_LEN = 400;       // max characters to display

  let debounceTimer = null;
  let currentBubble = null;
  let session = null;
  let modelReady = false;

  // Utility: create floating bubble
  function createBubble(x, y, text) {
    removeBubble();
    const bubble = document.createElement('div');
    bubble.className = 'autosummary-bubble';
    bubble.innerHTML = `
      <div class="close-btn" title="Close">✕</div>
      <div class="title">Summary</div>
      <div class="content">${escapeHtml(text)}</div>
      <div class="source">Summarized by Gemini Nano (local)</div>
    `;
    document.body.appendChild(bubble);
    // position
    bubble.style.left = Math.min(window.innerWidth - 440, x) + 'px';
    bubble.style.top = Math.min(window.innerHeight - 140, y + 10) + 'px';
    bubble.querySelector('.close-btn').addEventListener('click', removeBubble);
    currentBubble = bubble;
  }

  function updateBubbleText(text) {
    if (!currentBubble) return;
    const contentDiv = currentBubble.querySelector('.content');
    contentDiv.textContent = text;
  }

  function removeBubble() {
    if (currentBubble && currentBubble.parentNode) {
      currentBubble.parentNode.removeChild(currentBubble);
      currentBubble = null;
    }
  }

  function escapeHtml(s) {
    if (!s) return '';
    return s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  // Check availability and create session when needed.
  async function ensureModelSession() {
    try {
      // The Prompt API objects are available in the page context as LanguageModel.
      if (!window.LanguageModel) {
        console.warn('Prompt API (LanguageModel) not available on this page.');
        modelReady = false;
        return false;
      }

      const available = await LanguageModel.availability();
      // availability returns strings like 'available', 'downloading', 'unavailable', 'downloadable'
      if (available === 'unavailable') {
        console.warn('Language model unavailable on this machine.');
        modelReady = false;
        return false;
      }

      // if not created, create a session with expectedInputs/outputs
      if (!session) {
        session = await LanguageModel.create({
          expectedInputs: [{ type: 'text', languages: ['en'] }],
          expectedOutputs: [{ type: 'text', languages: ['en'] }],
          // monitor download progress if needed:
          monitor(m) {
            m.addEventListener('downloadprogress', (e) => {
              // you could show progress to the user
              console.log('download progress', e.loaded);
            });
          }
        });
      }

      modelReady = true;
      return true;
    } catch (err) {
      console.error('Error initializing Prompt API session:', err);
      modelReady = false;
      return false;
    }
  }

  // Build the summarization prompt
  function buildSummaryPrompt(selectedText) {
    const prompt = `Summarize the following text concisely in 3-4 short sentences, keep only the core ideas and avoid filler. If there are actionable points, list them briefly. Keep answer short (<= 120 words):

${selectedText}

Summary:`;
    return prompt;
  }

  // Do the summarization (tries local Prompt API, falls back by sending message for cloud if not available)
  async function summarizeText(selectedText) {
    // prefer local built-in Prompt API
    if (!session) {
      await ensureModelSession();
    }
    if (modelReady && session) {
      try {
        // show interim bubble
        const selRect = window.getSelection().rangeCount ? window.getSelection().getRangeAt(0).getBoundingClientRect() : {x: 20, y: 20};
        createBubble(selRect.x || 20, selRect.y || 20, 'Summarizing...');
        const prompt = buildSummaryPrompt(selectedText);
        const result = await session.prompt(prompt);
        // result is a string
        const trimmed = (result || '').trim().slice(0, MAX_SUMMARY_LEN);
        updateBubbleText(trimmed || 'No summary returned.');
        return trimmed;
      } catch (err) {
        console.error('Local Prompt API error:', err);
        updateBubbleText('Local summarization failed — see console.');
        // fallthrough to fallback
      }
    }

    // Fallback: send to background to call cloud Gemini (not implemented here by default).
    // We will attempt to call an OAuth/fetch-based flow via runtime message.
    try {
      const bubblePos = window.getSelection().rangeCount ? window.getSelection().getRangeAt(0).getBoundingClientRect() : {x:20,y:20};
      createBubble(bubblePos.x || 20, bubblePos.y || 20, 'Using remote summarizer...');
      const resp = await chrome.runtime.sendMessage({ type: 'FALLBACK_SUMMARIZE', text: selectedText });
      if (resp && resp.summary) {
        updateBubbleText(resp.summary.slice(0, MAX_SUMMARY_LEN));
        return resp.summary;
      } else {
        updateBubbleText('Remote summarizer failed or not configured.');
        return null;
      }
    } catch (err) {
      console.error('Fallback summarize rpc error:', err);
      updateBubbleText('Remote summarizer unavailable.');
      return null;
    }
  }

  // selection handler
  function handleSelectionEvent(ev) {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(async () => {
      const sel = window.getSelection();
      if (!sel) return;
      const text = sel.toString().trim();
      if (!text || text.length < MIN_CHARS) {
        // too short, clear bubble
        // removeBubble();
        return;
      }

      // Use selection bounding rect for bubble position
      const range = sel.rangeCount ? sel.getRangeAt(0) : null;
      const rect = range ? range.getBoundingClientRect() : { x: 20, y: 20 };

      // ensure model session (this requires a user interaction)
      await ensureModelSession();

      await summarizeText(text);
    }, DEBOUNCE_MS);
  }

  // attach events
  document.addEventListener('mouseup', handleSelectionEvent);
  document.addEventListener('keyup', handleSelectionEvent); // keyboard selection
  // optional: selectionchange can be noisy; combined with debounce it's okay
  document.addEventListener('selectionchange', () => {
    // do nothing here — we rely on mouseup/keyup debounced calls
  });

  // Clean up on navigation
  window.addEventListener('beforeunload', () => {
    if (session && typeof session.destroy === 'function') {
      try { session.destroy(); } catch (e) {}
    }
  });

  // Helper: listen for a message to close bubble
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg && msg.type === 'CLOSE_SUMMARY_BUBBLE') {
      removeBubble();
      sendResponse({ ok: true });
    }
  });

})();
