'use strict'
const el = (id) => document.getElementById(id)
const previews = ['trycard', 'sample-dm', 'sample-end']
const steps = ['10 minutes later', '1 hour later', 'Friday, 9 AM']
const buttons = Array.from(el('sample-chips').querySelectorAll('button'))
let at = 0
function show(n, focus) {
  previews.forEach((s, i) => (el(s).hidden = i !== n))
  document.querySelector('.demo').classList.toggle('played', n > 0)
  el(previews[n])
    .querySelector(focus || 'button')
    .focus({ preventScroll: true })
}
buttons.forEach(
  (b, i) =>
    (b.onclick = () => {
      at = i
      buttons.forEach((node, num) => node.setAttribute('aria-pressed', String(num === i)))
    }),
)
el('sample-go').onclick = () => {
  el('sample-time').textContent = steps[at]
  show(1)
}
function finish(done) {
  el('demo-result').textContent = done ? 'All done.' : 'Snoozed for 10 minutes.'
  el('demo-outcome').textContent = done
    ? 'It’s off your list. You have five minutes to undo.'
    : 'Your next DM will have the same link back to Mara’s message.'
  el('sample-undo').hidden = !done
  show(2, done ? '#sample-undo' : '[data-reset]')
}
el('sample-undo').onclick = () => show(1)
el('sample-done').onclick = () => finish(true)
el('sample-nap').onclick = () => finish(false)
for (const btn of document.querySelectorAll('[data-reset]'))
  btn.onclick = () => show(0, '[aria-pressed=true]')

function openRefreshHelp() {
  if (location.hash !== '#discord-refresh') return
  const help = el('discord-refresh')
  help.open = true
  help.scrollIntoView({ block: 'center' })
}
window.addEventListener('hashchange', openRefreshHelp)
openRefreshHelp()
