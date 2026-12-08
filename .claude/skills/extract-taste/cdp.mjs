// CCv3 addition to extract-taste: the browser protocol pieces that are tested without a browser.

/** The value of p, or undefined after ms. The timer is cleared, so a finished command lets the process end. */
export function timeout(p, ms) {
  let timer
  const late = new Promise((r) => {
    timer = setTimeout(r, ms)
  })
  return Promise.race([p, late]).finally(() => clearTimeout(timer))
}

/** The commands that wait for a reply from the browser. When the browser ends, each of them fails, and so does every later one. */
export function commandQueue(write) {
  const pending = new Map()
  let id = 0
  let ended = null
  return {
    send(message) {
      return new Promise((ok, fail) => {
        if (ended) return fail(ended)
        pending.set(++id, { ok, fail })
        write({ id, ...message })
      })
    },
    reply(msg) {
      const waiting = msg.id === undefined ? undefined : pending.get(msg.id)
      if (!waiting) return
      pending.delete(msg.id)
      if (msg.error) waiting.fail(new Error(msg.error.message))
      else waiting.ok(msg.result ?? {})
    },
    close(reason) {
      ended ??= new Error(reason)
      for (const waiting of pending.values()) waiting.fail(ended)
      pending.clear()
    },
  }
}

/** Page.navigate answers normally for a failed load and names the failure in errorText: without this the error page is captured. */
export async function navigate(send, url) {
  const result = await send('Page.navigate', { url })
  if (result?.errorText) throw new Error(`The page did not load (${result.errorText}): ${url}`)
}
