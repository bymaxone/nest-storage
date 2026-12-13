/**
 * @fileoverview A promise the library cannot follow, vouch for or wait to the end of: it is refused,
 * and no rejection is left without a handler behind the refusal. Jest fails the running test for a
 * rejection nobody handles, so a case that gives one time to be reported also asserts that.
 * @layer server/utils
 */
import { follow, isRootRefusal, tagged } from './prototype-guard'
import { allOf, settleOrCut, stepOf, verdictOf } from './settle-or-cut'

/** Long enough for the engine to report a rejection that nothing handled. */
const reported = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20))

/** What `pending` rejected with; fails the test when it fulfilled. */
async function reasonOf(pending: PromiseLike<unknown>): Promise<unknown> {
  try {
    await pending
  } catch (error) {
    return error
  }
  throw new Error('expected a rejection')
}

/**
 * A `Promise` subclass whose species lookup throws on the reads `broken` picks, counted from 1. Every
 * `then` of an instance reads it once.
 */
function speciesBrokenOn(broken: (read: number) => boolean): PromiseConstructor {
  let reads = 0
  return class extends Promise<unknown> {
    static override get [Symbol.species](): PromiseConstructor {
      reads += 1
      if (broken(reads)) throw new Error('no species')
      return Promise
    }
  } as PromiseConstructor
}

/** A thenable that plants a key on `Object.prototype` as soon as it is followed, then settles. */
function plantingThenable(
  settle: (resolve: (value: unknown) => void, reject: (reason: unknown) => void) => void
): PromiseLike<unknown> {
  const thenable = {}
  Object.defineProperty(thenable, 'then', {
    value: (resolve: (value: unknown) => void, reject: (reason: unknown) => void): void => {
      Reflect.set(Object.prototype, 'plantedByThen', true)
      settle(resolve, reject)
    }
  })
  return thenable as PromiseLike<unknown>
}

afterEach(() => {
  Reflect.deleteProperty(Object.prototype, 'plantedByThen')
})

describe('a promise whose constructor cannot be pinned', () => {
  /*
   * A frozen promise takes no constructor: the refusal replaces it, and its rejection must be heard.
   */
  it('leaves no rejection unhandled when it is the one refused', async () => {
    const own = Object.freeze(Promise.reject(new Error('own')))

    const reason = await reasonOf(tagged(own))
    await reported()

    expect(isRootRefusal(reason)).toBe(true)
  })

  /*
   * The caller awaits the refusal next, so it is pinned like any other answer on a decision path.
   */
  it('answers with a refusal that carries its own pinned constructor', async () => {
    const answer = tagged(Object.freeze(Promise.resolve('kept back')))

    const pinned = Object.getOwnPropertyDescriptor(answer, 'constructor')

    expect(isRootRefusal(await reasonOf(answer))).toBe(true)
    expect(pinned).toMatchObject({ value: Promise, writable: false, configurable: false })
  })
})

describe('a native promise that cannot be followed', () => {
  /*
   * The refusal is handed to the caller instead of the outcome, which still needs a handler.
   */
  it('is refused by follow with its own rejection handled', async () => {
    const work = speciesBrokenOn(() => true).reject(new Error('work'))
    const refused = jest.fn<undefined, [unknown]>()

    follow(work, jest.fn(), refused)
    await reported()

    expect(refused).toHaveBeenCalledTimes(1)
    expect(isRootRefusal(refused.mock.calls[0]?.[0])).toBe(true)
  })

  /*
   * The step marks the promise before it follows it, so the lookup that fails is the one that follows.
   */
  it('is refused by a step of a read when its species fails after the first lookup', async () => {
    const work = speciesBrokenOn((read) => read > 1).resolve('chunk')

    expect(isRootRefusal(await reasonOf(stepOf(work)))).toBe(true)
  })

  /*
   * Frozen, so it cannot be marked while its species fails: the mark made after following it is the
   * only one left to attach a handler.
   */
  it('is handled by allOf when it was frozen and its species failed only once', async () => {
    const work = Object.freeze(speciesBrokenOn((read) => read === 1).reject(new Error('work')))

    const reason = await reasonOf(allOf([work]))
    await reported()

    expect(isRootRefusal(reason)).toBe(true)
  })
})

describe('a wait that ends before the work is followed', () => {
  /*
   * The work is never followed when `arm` throws, so it has only the mark made on entry.
   */
  it('leaves the work of settleOrCut handled when arming the cut throws', async () => {
    const work = Promise.reject(new Error('work'))
    const failure = new Error('arm')

    const reason = await reasonOf(
      settleOrCut(work, () => {
        throw failure
      })
    )
    await reported()

    expect(reason).toBe(failure)
  })

  /*
   * The library's own wait has already rejected when the refusal leaves it behind.
   */
  it('leaves nothing unhandled when the runtime is refused after a work that already rejected', async () => {
    const work = plantingThenable((_resolve, reject) => {
      reject(new Error('work'))
    })

    const reason = await reasonOf(verdictOf(work))
    await reported()

    expect(isRootRefusal(reason)).toBe(true)
  })

  /*
   * The key is gone again by the time the work has answered: only the check made right before the
   * await can see it.
   */
  it('refuses a runtime changed by the start of the work, even one restored before the answer', async () => {
    const work = plantingThenable((resolve) => {
      queueMicrotask(() => {
        Reflect.deleteProperty(Object.prototype, 'plantedByThen')
      })
      resolve('verdict')
    })

    expect(isRootRefusal(await reasonOf(verdictOf(work)))).toBe(true)
  })
})
