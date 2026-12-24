import { browserSupportsWebAuthn, startAuthentication, startRegistration } from '@simplewebauthn/browser'
import { useQuery } from '@tanstack/react-query'
import type { PasskeyFor, Session } from '../../shared/api.ts'
import { api, Failure, plainWords } from './api.ts'
import { queryClient } from './client.ts'

export const useSession = () => useQuery({ queryKey: ['session'], queryFn: () => api<Session>('/session') })

export const hasPasskeys = () => browserSupportsWebAuthn()

type LoginOptions = Parameters<typeof startAuthentication>[0]['optionsJSON']
type RegisterOptions = Parameters<typeof startRegistration>[0]['optionsJSON']

// Nothing that was read as one person stays for the next. The session itself is watched, so it's replaced, not removed.
function started(session: Session) {
  queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== 'session' })
  queryClient.getMutationCache().clear()
  queryClient.setQueryData(['session'], session)
}

export async function signIn() {
  const optionsJSON = await api<LoginOptions>('/auth/login/options', {})
  const response = await startAuthentication({ optionsJSON })
  started(await api<Session>('/auth/login/verify', { response }))
}

export async function register(token: string, name: string) {
  const optionsJSON = await api<RegisterOptions>('/auth/register/options', name ? { token, name } : { token })
  const response = await startRegistration({ optionsJSON })
  started(await api<Session>('/auth/register/verify', { token, response }))
}

/** One use, for one action or one look at text. */
export async function passkeyAgain(what: PasskeyFor) {
  const optionsJSON = await api<LoginOptions>('/auth/again/options', { for: what })
  const response = await startAuthentication({ optionsJSON })
  await api('/auth/again/verify', { response })
}

export async function signOut() {
  await api('/auth/logout', {})
  const demo = queryClient.getQueryData<Session>(['session'])?.demo ?? false
  started({ person: null, setup: false, demo })
}

export function passkeyWords(error: unknown): string {
  if (error instanceof Failure) return plainWords(error)
  const name = error instanceof Error ? error.name : ''
  if (name === 'NotAllowedError' || name === 'AbortError') return 'The passkey wasn’t used: it was cancelled or took too long. Try again.'
  if (name === 'InvalidStateError') return 'This device already has a passkey for Control. Sign in with it.'
  if (name === 'SecurityError') return 'Passkeys don’t work at this address. Open Control at the address it was set up for.'
  return 'The passkey didn’t work. Try again, or use another device.'
}
