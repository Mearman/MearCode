# Machine identity and encrypted channel

A route says where to send bytes. It does not say who answers. An environment identifier is public and can be copied, so it cannot carry trust. This page defines the thing that can, and the channel built on it.

## Identity

Each environment has one long-lived identity key pair. The private half stays in the server's secret store and is separate from any T3 Connect key, so that losing or replacing one leaves the other. The public half is in the machine's public description, and people compare it as a fingerprint of at least 20 bytes, since a shorter one could be matched by searching.

- MearCode and upstream's app on one computer are different environments with different keys.
- A database copied without its secrets gets a new identity, so a copy cannot pass for the original. A machine copied with its secrets has the same identity, and [nothing tells the two apart](README.md#what-this-design-does-not-guarantee).
- **A key is never renewed. A new key is a new machine, which is paired again.** If a machine answers with a key other than the pin, nothing is sent and the person is shown both fingerprints. Pairing again on the device that held the pin accepts the new key in its place, once it matches what the other machine shows. A key that endorses its own successor was rejected: whoever stole the old key could use it. When the device that confirmed or accepted a key [is removed](discovery-and-introductions.md#what-the-party-caused), the key is no longer trusted, an earlier one is not trusted again, and other keys are refused as before.
- **A damaged key with no backup is given up by hand.** A server never replaces a key file that is there and cannot be used, since that would silently make it another machine. A file that the server may not read is not damaged, so look at its permissions first. Restoring the file brings the identity back too. Without a copy of it, delete `machine-identity-ed25519-private-key.bin` in the `secrets` folder of the server's data and restart the server. Only a start creates a key, so deleting the file is not enough. The result is a new key and so a new machine: whoever had confirmed the old one is shown both fingerprints and confirms or pairs again. The file is only the 32 bytes of the key, so a file of that length with other bytes in it is not noticed as damaged and is simply another key.
- Every signed statement names its purpose, so a signature made for one purpose is never valid for another.

**Identity is proved only inside a channel, and every proof covers that channel's handshake.** This holds in both directions, for a target and for a linking server that says who it is. A signature over a challenge sent in the open proves nothing, because a machine in the middle can pass the challenge to the real machine and the answer back. Reading a key from the public description catches a wrong address and not an attacker, who can copy the description.

## Which machine is meant

An environment identifier is a name that anyone can use, and an app or a machine hears of others in many ways: from a person, an introduction, a link, a copy, a link report, a list of found machines, the T3 Connect account, a notification, the place a thread moved to, a task or workflow step that was delegated, the sender of a message, or a link to a thread. **What is meant is always the identifier together with the key that whoever mentions it holds for that machine.** A key that somebody else names is their word. It tells machines apart and never becomes a pin.

- **Where both sides have a confirmed key, the keys decide:** the same key is the same machine, and another one is another machine.
- **Where one side or both have none,** a machine that a person added here by hand is the one meant, as today, unless it is seen to show another key than the other side has confirmed. That covers a stock machine, and one paired before keys existed. One that was introduced or found is not, until a person says once that it is meant. The answer is kept for that identifier and that key.
- **A link to a thread is read as a mention by the machine whose thread it stands in,** with the key that this machine's own link has. Elsewhere it has no key.
- **Two that are not the same stay apart.** Both are shown, with what is different. Neither replaces, hides, joins or answers for the other, nothing written for one is sent to the other, and a link that could mean either asks the person.
- **This is decided each time something is shown, opened or sent,** and not only when a machine is added. It therefore makes no difference which of the two was heard of first.
- **A thread, a run, a request or a project belongs to the machine that is meant.** Its own identifier is looked up there and nowhere else. After a move that keeps a thread's identity, the machine that goes on is the one that the old owner's statement names with its key.
- **What a machine or an app says about itself is a label:** its name, its kind, its projects and their repositories. Where two have the same name, each also says how it was added, and by whom. Projects of one repository may be shown together, but nothing is started on an introduced machine for that reason: the person picks it first.
- **What was filed under a link belongs to that link.** Copies, the keys of repeated sends and a move that is under way have [rules of their own](routes-and-health.md#reachable-means-the-link-works). A delegated task or a workflow step is followed over a new link only if that link does not show another key than the old one.

**The limit:** where a machine is known only from the word of one that lies, it is whatever that one says. A person who then adds the real one is shown both keys.

## Where a pin comes from

| Source                                                                                          | Accepted                                                                                                                                                                                                                                                             |
| ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A pairing link, which carries the key beside the code                                           | Yes. The person moved the link between the machines.                                                                                                                                                                                                                 |
| An introduction from a machine marked as an introducer                                          | Yes, within that introducer's cap, and never in place of an existing link or pin, of [one that was dropped](discovery-and-introductions.md#what-is-remembered-of-a-dropped-machine), or of one that is [known here by the same identifier](#which-machine-is-meant). |
| A pairing code that a linked machine fetched, as when an app is paired through a machine's link | Kept as unconfirmed, since that machine passed it on and not the person. If the address shows another key than that machine's link has, no code is sent.                                                                                                             |
| A person confirming that the fingerprint matches the one shown on the other machine             | Yes.                                                                                                                                                                                                                                                                 |
| A key read over an existing connection to a machine paired before keys existed                  | Kept as unconfirmed. Nothing that needs a pin uses it until the person confirms it or pairs again.                                                                                                                                                                   |
| An announcement, a link report, or a machine on the path                                        | Never. At most it is a suggestion to look.                                                                                                                                                                                                                           |
| The T3 Connect account listing                                                                  | Never by itself.                                                                                                                                                                                                                                                     |

**The account does not vouch for a key.** Its listing carries none, and reading one through the tunnel trusts the operator of the tunnel. A person may still confirm the fingerprint of a machine they found that way.

**A pairing link that names a key does not say that the machine offers the channel.** It says so separately, and only while the machine does.

- **Where the link says so,** the code is spent inside the channel, or over a transport already verified for that address (validated TLS, or [Tailscale by its own status](routes-and-health.md#reachable-means-the-link-works)).
- **Where it does not,** pairing an app works as it does without any of this, over a plain local address and over loopback too. That is a stock release, or a machine with every feature that needs the channel off. If the link names a key and the machine shows another, no code is sent.
- **For a machine that was only found,** and not named by a person's link or address, a code without a key goes over the local network only after the person confirms the fingerprint, because anyone can announce a machine under a familiar name and collect the code.
- **A new link between two machines** follows the same rule. At an address that a person gave, and that is accepted for links today, it is made as today unless the other machine is known to offer the channel. At an address that was found, it needs the channel or an address [that is verified](routes-and-health.md#reachable-means-the-link-works). A link that already exists goes on, and can be made again, at the addresses it has.

A person confirms or accepts a key on any client and on the command line. Agents can see the state of a key and cannot change it.

An inbound link session records the identity that was proved in a channel, whatever address the link otherwise uses. Without that, a machine cannot say which of its sessions belong to a machine being removed.

## Channel

One channel runs from a client, or a linking server, to one target and ends only there, through any number of machines. Inside it the target applies the same authentication and permissions as on any connection. The channel grants nothing.

- **Pattern.** The client knows the target's key in advance and is otherwise anonymous to the handshake; it authenticates inside with its own credential. The published pattern for that is Noise NK, with X25519, ChaCha20-Poly1305 and SHA-256. The key used in the handshake is short-lived and certified by the identity key, so the identity key signs and does nothing else. If the short-lived key leaks, the exposure lasts at most as long as its certificate.
- **One target.** A proof an app or server makes inside a channel names that target, so nothing a target or an introducer receives can be used at another machine.
- **First message.** It carries no credential, command or content. In this pattern a recorded first message can be replayed and is readable by someone who later obtains the target's handshake key. Everything of value waits for the target's reply.
- **Integrity.** A changed, repeated, reordered or missing record ends the channel. An end that the other side did not authenticate is reported as cut off, never as a normal close. A channel is replaced before its counters could repeat.
- **No resumption.** A lost connection makes a new channel. What was in flight is settled by the [outbox](outbox.md), not by the channel.
- **Compression** happens inside, one message at a time. Compressing across messages would let attacker-chosen text reveal neighbouring secrets by its size.
- **Many streams** share a channel, each with its own flow control, so a large transfer cannot starve an approval.
- **Strangers.** An unauthenticated peer can hold a channel only briefly, and one source can hold only a few. For a relayed channel the source is the linked machine that forwarded it, with an allowance of its own, and the relay in turn limits each of its callers, so that one caller cannot use up what others behind the same relay need. Web pages from unexpected origins are refused.
- **Removing or unlinking** a machine, or revoking its session, ends its open channels at once.

## No silent downgrade

- A relayed path always uses the channel. A target that cannot, such as a stock release, is reached directly or not at all, and the interface says why.
- **The requirement belongs to the pinned machine and not to an address.** Once a client knows that a machine offers the channel, no unencrypted address of it is used in clear without the person's explicit agreement, including addresses never seen before and a machine that seems to have stopped offering it without proving that it has (below). A client knows this from the pairing link, which says so beside the key, from an introduction, or from one channel that worked. The public description alone cannot show that a machine has no channel, because someone on the network can remove the offer.
- **There is a way back when a machine stops offering it.** A person may turn the last feature that needs the channel off again, and what worked before must then go on, links with nobody present included. The client sends a fresh random value to the address, and the machine answers with a statement by its identity key that covers this value and says that it offers no channel now. Once that has been checked against the pin, the calls go on as they did before the channel was known, at the addresses they had. A machine in the middle gains nothing by passing the question on, because the real machine does not sign this while it offers the channel. The answer says nothing about who is at the address, and is used for nothing else. Without a valid answer nothing is sent, and the person is told and can agree by hand, for an app and for a link. That is the way for a machine that went back to a stock release, which cannot sign.
- A wrong clock on a device makes a valid handshake certificate look expired. That is shown as a clock problem with both times, not as a wrong key.
- An app's routes in use before any of this keep working as they did until the person turns on a feature that needs the channel. A link's stored addresses keep working for [the calls links already make](routes-and-health.md#reachable-means-the-link-works), and once the other machine's key is pinned and it is known to offer the channel, those calls go through it.

## What "audited" means here

Issue #131 asks for a maintained, audited library. **For the handshake there is none to be had in TypeScript, as far as the package registry, the projects' own documentation and a web search show.** What can be claimed:

- The cryptographic primitives come from the `@noble` packages, whose [curves](https://github.com/paulmillr/noble-curves#security), [ciphers](https://github.com/paulmillr/noble-ciphers#security) and [hashes](https://github.com/paulmillr/noble-hashes#security) have published audits of named versions. Those audits cover the primitives and not a handshake, counter or framing. The versions in use must be ones the maintainer still supports, and may be later than the audited ones.
  - `@noble/curves`: all of it at 2.3.0 by Trail of Bits (August 2026). Earlier audits covered parts: 1.6.0 by Cure53, 1.2.0 by Kudelski Security and 0.7.3 by Trail of Bits.
  - `@noble/ciphers`: 1.0.0 by Cure53 (September 2024).
  - `@noble/hashes`: 1.0.0 by Cure53 (January 2022).
- The pattern is [published](https://noiseprotocol.org/noise.html), and the implementation is checked against independently published test vectors.
- The handshake, record and stream code is this project's own and is **not audited**. It is small and kept in one place. A review by someone, or an agent, that did not write it is required, and is described as a review, not as an audit. **No released build can switch the channel on before that review is done:** the endpoint exists only while a feature that needs it is on, and every such feature waits for the review. Those features are off by default.

JavaScript can promise neither constant-time execution nor erasure of secrets from memory. The documentation for users says the channel is unaudited. A maintained and audited implementation replaces this one when there is one.

The alternatives fail for stated reasons. Other maintained Noise packages lack this pattern or offer it only in an unreviewed form. Public-key message encryption alone gives no forward secrecy. TLS cannot be run by a web page over a relayed socket. WebRTC needs a separate stack on servers and phones.

## What the channel does not hide

- Machines on the path see which machines talk, when and how much, and can delay or drop traffic.
- **A web app is only as trustworthy as whatever served its page.** A page served by a relaying machine can be altered by that machine, and a page served over an unencrypted network by anyone on it. Desktop and mobile apps do not have this limit. The interface says so when a web page uses a relayed route through the machine that served it.
- The target reads everything, as it must.
