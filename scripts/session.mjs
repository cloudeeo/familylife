// Sign-in for the scripts. With sign-in on, a script acts as one person:
// FL_PERSON (a name, as on the sign-in page) and FL_PIN in the environment.
// Without them it calls the API as is, which works when the server runs with
// AUTH=0. The returned function is a drop-in for fetch that sends the session
// cookie; the PIN is read from the environment only and never printed.

export async function signedFetch(url) {
  const person = process.env.FL_PERSON;
  const pin = process.env.FL_PIN;
  if (!person || !pin) return globalThis.fetch;
  const session = await (await globalThis.fetch(`${url}/api/session`)).json();
  if (!session.auth) return globalThis.fetch;
  const p = (session.people ?? []).find((x) => x.name.toLowerCase() === person.toLowerCase());
  if (!p) throw new Error(`FL_PERSON: nobody called "${person}" can sign in`);
  const res = await globalThis.fetch(`${url}/api/session`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ personId: p.id, pin }) });
  if (!res.ok) throw new Error(`sign-in as ${p.name}: HTTP ${res.status}`);
  const cookie = res.headers.get('set-cookie').split(';')[0];
  return (input, init = {}) => globalThis.fetch(input, { ...init, headers: { ...(init.headers ?? {}), Cookie: cookie } });
}
