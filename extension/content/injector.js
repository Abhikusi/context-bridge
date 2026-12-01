/**
 * ContextBridge Composer Injector
 * Finds the active LLM chat input box, injects a Handoff Capsule cleanly,
 * and shows a floating status toast.
 */
(function (rootScope) {
  'use strict';

  const COMPOSER_SELECTORS = [
    '#prompt-textarea',
    'div.ProseMirror[contenteditable="true"]',
    'div[contenteditable="true"][role="textbox"]',
    'rich-textarea div[contenteditable="true"]',
    'textarea[placeholder*="Ask"]',
    'textarea[placeholder*="Message"]',
    'textarea[placeholder*="Reply"]',
    'textarea[placeholder*="Type"]',
    'textarea',
    '[contenteditable="true"]',
  ];

  function isElementVisible(el) {
    if (!el) return false;
    const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
    if (!rect) return true;
    return rect.width > 0 && rect.height > 0;
  }

  function findComposer(doc) {
    for (const selector of COMPOSER_SELECTORS) {
      const candidates = Array.from(doc.querySelectorAll(selector));
      const visible = candidates.find(isElementVisible);
      if (visible) return visible;
    }
    return null;
  }

  function setNativeTextareaValue(textarea, value) {
    const proto = rootScope.HTMLTextAreaElement && rootScope.HTMLTextAreaElement.prototype;
    const descriptor = proto && Object.getOwnPropertyDescriptor(proto, 'value');
    if (descriptor && descriptor.set) {
      descriptor.set.call(textarea, value);
    } else {
      textarea.value = value;
    }
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    textarea.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function setContentEditableValue(el, value, doc) {
    el.focus();

    // Try DataTransfer paste simulation first (works reliably with ProseMirror / Lexical / Quill)
    try {
      const dt = new DataTransfer();
      dt.setData('text/plain', value);
      const pasteEvent = new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: dt,
      });
      const handled = !el.dispatchEvent(pasteEvent);
      if (handled && (el.innerText || el.textContent || '').trim().length > 0) {
        return true;
      }
    } catch {
      // Fall back to direct DOM / execCommand insertion
    }

    try {
      const selection = rootScope.getSelection && rootScope.getSelection();
      if (selection && doc.createRange) {
        const range = doc.createRange();
        range.selectNodeContents(el);
        selection.removeAllRanges();
        selection.addRange(range);
      }
      if (doc.execCommand && doc.execCommand('insertText', false, value)) {
        el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
        return true;
      }
    } catch {
      // Final fallback below
    }

    el.textContent = value;
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
    return true;
  }

  function injectTextIntoComposer(el, text, doc) {
    const tag = (el.tagName || '').toLowerCase();
    if (tag === 'textarea' || tag === 'input') {
      el.focus();
      setNativeTextareaValue(el, text);
      return true;
    }
    return setContentEditableValue(el, text, doc);
  }

  function showToast(doc, title, subtitle, isError = false) {
    const existing = doc.getElementById('contextbridge-toast');
    if (existing) existing.remove();

    const toast = doc.createElement('div');
    toast.id = 'contextbridge-toast';
    Object.assign(toast.style, {
      position: 'fixed',
      bottom: '22px',
      right: '22px',
      zIndex: '2147483647',
      maxWidth: '360px',
      padding: '12px 16px',
      borderRadius: '12px',
      background: isError ? '#3b1822' : '#0f172a',
      color: '#f8fafc',
      border: isError ? '1px solid #f43f5e' : '1px solid #38bdf8',
      boxShadow: '0 12px 32px rgba(0, 0, 0, 0.35)',
      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      fontSize: '13px',
      lineHeight: '1.4',
    });

    const titleEl = doc.createElement('div');
    titleEl.textContent = title;
    Object.assign(titleEl.style, {
      fontWeight: '600',
      color: isError ? '#fda4af' : '#7dd3fc',
      marginBottom: '4px',
    });

    const bodyEl = doc.createElement('div');
    bodyEl.textContent = subtitle;
    Object.assign(bodyEl.style, {
      color: '#cbd5e1',
      fontSize: '12px',
    });

    toast.appendChild(titleEl);
    toast.appendChild(bodyEl);
    doc.body.appendChild(toast);

    setTimeout(() => {
      if (toast.parentNode) toast.remove();
    }, 6500);
  }

  async function waitForComposerAndInject(payload) {
    const doc = rootScope.document;
    const text = payload && payload.text ? String(payload.text) : '';
    const autoSubmit = Boolean(payload && payload.autoSubmit);
    const timeoutMs = Number((payload && payload.timeoutMs) || 15000);

    if (!text) {
      return { ok: false, error: 'Empty capsule text' };
    }

    const start = Date.now();
    let composer = findComposer(doc);

    while (!composer && Date.now() - start < timeoutMs) {
      await new Promise((r) => setTimeout(r, 350));
      composer = findComposer(doc);
    }

    // Always also attempt clipboard write as a safety net
    try {
      if (rootScope.navigator && rootScope.navigator.clipboard) {
        await rootScope.navigator.clipboard.writeText(text);
      }
    } catch {
      // Clipboard might require user gesture in some contexts; ignore safely
    }

    if (!composer) {
      showToast(
        doc,
        'ContextBridge: Composer not found',
        'Your capsule was copied to clipboard—press Cmd+V / Ctrl+V in the chat box.',
        true
      );
      return { ok: false, copiedToClipboard: true, error: 'Composer element not found' };
    }

    injectTextIntoComposer(composer, text, doc);

    if (autoSubmit) {
      setTimeout(() => {
        const sendBtn =
          doc.querySelector('button[data-testid="send-button"]') ||
          doc.querySelector('button[aria-label*="Send"]') ||
          doc.querySelector('button[type="submit"]');
        if (sendBtn && !sendBtn.disabled) {
          sendBtn.click();
        }
      }, 450);
    }

    showToast(
      doc,
      'ContextBridge: Context Loaded',
      autoSubmit
        ? 'Handoff capsule injected and submitted.'
        : 'Handoff capsule injected into chat box. Review & press Enter to continue!',
      false
    );

    return { ok: true };
  }

  const api = {
    COMPOSER_SELECTORS,
    findComposer,
    injectTextIntoComposer,
    waitForComposerAndInject,
  };

  rootScope.__ContextBridgeInjector = api;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
