'use strict'
;(() => {
  const $ = (id) => document.getElementById(id),
    repo = 'https://github.com/Kav-K/Bellmark',
    api = 'https://api.github.com/repos/Kav-K/Bellmark/'
  const info = async (url) => {
    const response = await fetch(url, {
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      signal: AbortSignal.timeout(11000),
    })
    if (!response.ok) throw Error()
    return response.json()
  }
  const valid = (d) => /^[a-f0-9]{64}$/.test(d)
  const time = (ms) => new Date(ms).toLocaleString()
  async function live() {
    const nonce = crypto.randomUUID().replaceAll('-', '')
    const d = await info('/build.json?challenge=' + nonce)
    if (
      !d.checked ||
      !d.gateway ||
      d.challenge !== nonce ||
      d.commit !== d.phoneCommit ||
      d.commit !== d.timeCommit ||
      ![d.phoneCheckedAt, d.timeCheckedAt, d.webAndBotCheckedAt].every(Number.isSafeInteger) ||
      !valid(d.manifestSHA256) ||
      !valid(d.bundleSHA256) ||
      !/^[a-f0-9]{40}$/.test(d.commit)
    )
      throw Error()
    for (const a of document.querySelectorAll('[data-code]'))
      a.href = repo + '/blob/' + d.commit + '/' + a.dataset.code
    $('health').textContent =
      'The web app, bot, phone worker and time service report the same release. Each process checked ' +
      d.files.toLocaleString() +
      ' files.'
    $('commit').textContent = d.commit
    $('commit').href = repo + '/commit/' + d.commit
    $('assets').href = repo + '/releases/tag/build-' + d.commit
    $('archive').textContent = d.bundleSHA256
    $('manifest').textContent = d.manifestSHA256
    $('time').textContent =
      'Web and bot · ' +
      time(d.webAndBotCheckedAt) +
      ' / Phone · ' +
      time(d.phoneCheckedAt) +
      ' / Time · ' +
      time(d.timeCheckedAt)
    $('verified').hidden = false
    return d
  }
  async function independent(commit) {
    const el = $('observation'),
      report = $('report')
    el.textContent = 'Checking the public GitHub Actions run for this commit…'
    try {
      const page = await info(
        api + 'actions/workflows/live.yml/runs?head_sha=' + commit + '&branch=main&per_page=5',
      )
      const run = page.workflow_runs.find(
        (r) =>
          r.path === '.github/workflows/live.yml' &&
          r.head_sha === commit &&
          r.head_branch === 'main' &&
          r.head_repository?.full_name === 'Kav-K/Bellmark' &&
          ['push', 'workflow_dispatch'].includes(r.event) &&
          Number.isSafeInteger(r.id),
      )
      if (!run) {
        el.textContent = 'No public check has been recorded for this commit.'
        return
      }
      report.href = repo + '/actions/runs/' + run.id
      report.hidden = false
      if (run.status !== 'completed') {
        el.textContent = 'GitHub’s independent check is still running.'
        return
      }
      if (run.conclusion !== 'success') {
        el.textContent =
          'The latest independent check did not pass. Review the run before relying on this release.'
        return
      }
      const jobs = await info(api + 'actions/runs/' + run.id + '/jobs?filter=latest')
      const job = jobs.jobs.find(
        (j) => j.name === 'compare' && j.head_sha === commit && j.conclusion === 'success',
      )
      const steps = [
        'Rebuild the public commit',
        'Compare the rebuilt archive',
        'Check the attested archive',
      ]
      if (
        !job ||
        !steps.every((start) =>
          job.steps.some((s) => s.name.startsWith(start) && s.conclusion === 'success'),
        )
      )
        throw Error()
      el.textContent =
        'GitHub independently rebuilt this commit, verified its signature and compared the live files on ' +
        time(job.completed_at) +
        '.'
      el.classList.add('pass')
    } catch {
      el.textContent =
        'The independent check could not be confirmed. Use Live checks below to inspect it on GitHub.'
    }
  }
  $('compare').onclick = async () => {
    $('compare').disabled = true
    const out = $('result')
    $('report').hidden = true
    $('report').removeAttribute('href')
    $('observation').textContent = ''
    $('observation').classList.remove('pass')
    out.classList.remove('pass')
    out.textContent = 'Comparing the live revision and both file hashes…'
    try {
      const d = await live()
      const [head, rel] = await Promise.all([
        info(api + 'commits/main'),
        info(api + 'releases/tags/build-' + d.commit),
      ])
      const sha = (name, value) =>
        rel.assets?.some((a) => a.name === name && a.digest === 'sha256:' + value)
      const signed = rel.assets?.some((a) => a.name === 'bellmark.sigstore.json')
      if (!sha('bellmark.tar', d.bundleSHA256) || !sha('release.json', d.manifestSHA256) || !signed)
        out.textContent =
          'The published hashes or attestation file could not be matched. Check the release before proceeding.'
      else if (head.sha !== d.commit)
        out.textContent =
          'Both release hashes match. The main branch currently points to a different commit.'
      else {
        out.textContent =
          'This is the latest commit on main. Both file hashes match GitHub’s release.'
        out.classList.add('pass')
        await independent(d.commit)
      }
    } catch {
      out.textContent =
        'Unable to compare right now. You can still inspect the raw record and GitHub release.'
    } finally {
      $('compare').disabled = false
    }
  }
  live().catch(() => {
    $('health').textContent =
      'Unable to confirm all running components. Try again shortly or review the raw record.'
  })
})()
