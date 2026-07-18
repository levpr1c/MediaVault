/**
 * Lightbox Bridge — plain JS loader (permanent path, not hashed).
 *
 * This file provides a stable <script src> target for HTML templates.
 * It loads the compiled IIFE bundle which defines window.Lightbox.
 *
 * Usage in HTML:
 *   <script src="/static/vue/bridge/lightbox.js"></script>
 *   <script> var lb = new Lightbox({ prefix: 'cm' }); lb.open(0, data); </script>
 */
(function () {
  if (typeof window !== 'undefined' && !window.Lightbox) {
    var s = document.createElement('script')
    s.src = '/static/dist/lightbox-bridge.js'
    s.defer = true
    document.head.appendChild(s)
  }
})()
