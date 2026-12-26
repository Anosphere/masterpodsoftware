import { verifyAuthenticationResponse, verifyRegistrationResponse } from '@simplewebauthn/server';
import { env } from '../config/env.js';
import { isObject } from '../util/is-object.js';

/**
 * The passkey checks, wrapping @simplewebauthn/server. Both verifications
 * expect the browser's PublicKeyCredential.toJSON() as the phone sends it,
 * the challenge the server issued (raw bytes; the library compares its
 * base64url form with clientDataJSON), the relying party id of the pod's
 * kind (rpIdOf below) and the WEB_ORIGIN list from the environment, and
 * user verification. The library throws on every failure,
 * so each wrapper turns that into { ok: false, reason } for the log.
 * One caller of verifyAuthentication, /unlock, hands it one origin more
 * than WEB_ORIGIN has, the analytics page's, and reads from its answer at
 * which origin the assertion was made.
 * Since 2026-11-20 one caller, /check-signing-passkey (spec section 22),
 * hands verifyAuthentication a challenge this server did not issue: its
 * caller's own.
 */

/**
 * The relying party id that a pod's passkeys are bound to, by the pod's
 * kind (spec section 39): BUSINESS_RP_ID for a business pod, RP_ID for a
 * personal anoPod. A passkey that was made under one of the two names
 * does not verify under the other, so the two kinds stay apart here too,
 * as they do on the phone, which offers a passkey only at its own name.
 * A caller that hands no kind is an error, so that no check falls back to
 * the personal name by itself: both verifications below call this inside
 * their try, and such a check fails with its reason in the log.
 */
export function rpIdOf(business) {
  if (typeof business !== 'boolean') throw new TypeError('a passkey check needs the kind of the pod');
  return business ? env.businessRpId : env.rpId;
}

/**
 * Verifies a registration for a pod of the given kind: `business` is true
 * for a business pod. Returns { ok: true, credentialId, publicKey }
 * with the credential id and the COSE public key as Buffers, or
 * { ok: false, reason }.
 */
export async function verifyRegistration(passkeyJson, challenge, business) {
  try {
    const result = await verifyRegistrationResponse({
      response: passkeyJson,
      expectedChallenge: challenge.toString('base64url'),
      expectedOrigin: env.webOrigins,
      expectedRPID: rpIdOf(business),
      requireUserVerification: true,
    });
    if (!result.verified) return { ok: false, reason: 'registration not verified' };
    const { credential } = result.registrationInfo;
    return {
      ok: true,
      credentialId: Buffer.from(credential.id, 'base64url'),
      publicKey: Buffer.from(credential.publicKey),
    };
  } catch (err) {
    return { ok: false, reason: err.message };
  }
}

/**
 * Verifies an assertion against the stored credential id and COSE public
 * key (Buffers). The sign counter is ignored: the stored counter is given
 * as 0, and the library only compares counters when one of them is above
 * 0, so a synced passkey reporting 0 and a hardware key counting up both
 * pass. `business` is the kind of the pod the passkey belongs to, true for
 * a business pod. `alsoOrigin`, when it is not null, is one origin that
 * is accepted beside those of WEB_ORIGIN. Returns { ok: true, origin } or
 * { ok: false, reason }: `origin` is the origin of the page at which the
 * passkey was used, as the browser wrote it into the assertion, and it
 * is one of the origins that were accepted.
 */
export async function verifyAuthentication(assertionJson, challenge, credentialId, publicKey, business, alsoOrigin = null) {
  try {
    const result = await verifyAuthenticationResponse({
      response: assertionJson,
      expectedChallenge: challenge.toString('base64url'),
      expectedOrigin: alsoOrigin === null ? env.webOrigins : [...env.webOrigins, alsoOrigin],
      expectedRPID: rpIdOf(business),
      requireUserVerification: true,
      credential: {
        id: credentialId.toString('base64url'),
        publicKey: new Uint8Array(publicKey),
        counter: 0,
      },
    });
    return result.verified ? { ok: true, origin: result.authenticationInfo.origin } : { ok: false, reason: 'assertion not verified' };
  } catch (err) {
    return { ok: false, reason: err.message };
  }
}

/**
 * True when the WebAuthn JSON carries a PRF output
 * (clientExtensionResults.prf.results). The PRF output is the phone's
 * secret and must never reach the server; both ceremonies refuse it.
 */
export function prfResultsPresent(json) {
  const prf = json?.clientExtensionResults?.prf;
  return isObject(prf) && prf.results !== undefined;
}

/** True when a registration reports clientExtensionResults.prf.enabled === true. */
export function prfEnabled(json) {
  return json?.clientExtensionResults?.prf?.enabled === true;
}

/**
 * Decodes a base64url string as the WebAuthn JSON carries them (rawId,
 * userHandle) to a Buffer; null for anything that is not one. Strict, unlike
 * decodeBytes, because a credential id has no fixed length to tell hex from
 * base64 by.
 */
export function decodeBase64Url(text) {
  if (typeof text !== 'string' || text.length === 0 || !/^[A-Za-z0-9_-]+$/.test(text)) return null;
  return Buffer.from(text, 'base64url');
}
