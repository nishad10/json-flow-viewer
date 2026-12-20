// vscode-shim.js — Phase W1 web port.
//
// media/main.js (the extension's webview renderer, used UNMODIFIED) expects
// two things from its host environment:
//   1. a global acquireVsCodeApi() returning { postMessage, setState, getState }
//   2. host -> renderer messages delivered as window 'message' events whose
//      `data` is the message object.
//
// This shim provides both, backed by a tiny in-page bus (window.__jfvBus)
// that web/host.ts plugs into:
//   - renderer postMessage(msg)  -> forwarded to the host handler
//     (messages posted before the host registers are buffered, because
//     main.js posts { type: 'ready' } the moment it loads, before the
//     host module has executed).
//   - bus.postToRenderer(msg)    -> dispatched as a MessageEvent('message'),
//     exactly what a real webview delivers.
//   - setState/getState          -> in-memory slot, API parity only;
//     main.js does not use them (the host owns persistence).
'use strict';

(function () {
  var hostHandler = null;
  var pending = [];
  var savedState = undefined;

  function deliverToHost(msg) {
    if (hostHandler) {
      hostHandler(msg);
    } else {
      pending.push(msg);
    }
  }

  window.__jfvBus = {
    /** Called once by the in-page host to receive renderer messages. */
    onRendererMessage: function (fn) {
      hostHandler = fn;
      while (pending.length > 0) {
        hostHandler(pending.shift());
      }
    },
    /** Called by the in-page host to send a message to the renderer. */
    postToRenderer: function (msg) {
      window.dispatchEvent(new MessageEvent('message', { data: msg }));
    },
  };

  window.acquireVsCodeApi = function () {
    return {
      postMessage: function (msg) {
        deliverToHost(msg);
      },
      setState: function (next) {
        savedState = next;
      },
      getState: function () {
        return savedState;
      },
    };
  };
})();
