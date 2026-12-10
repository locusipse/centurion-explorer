import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import type { CliConfig } from "./centurion-cli.js";
import { createLocalJWKSet, jwtVerify, type JSONWebKeySet } from "jose";

export interface Source {
  socket: string;
  scope: string;
  terminalSocket?: string;
  recordings?: string;
  /**
   * The Centurion program and store Explorer reads (EXPLORER_CENTURION, EXPLORER_CENTURION_STORE, EXPLORER_CENTURION_DATABASE):
   * spec data, gates and snapshots. Only the local source has one: hosted gets none.
   */
  centurion?: CliConfig;
}

interface Tenant {
  id: string;
  socket: string;
  terminalSocket?: string;
  recordings?: string;
  members: { subject: string; scope: string }[];
}

interface Policy {
  origin: string;
  issuer: string;
  audience: string;
  jwks: JSONWebKeySet;
  tenants: Tenant[];
}

export function loadPolicy(path: string) {
  const config: Policy = JSON.parse(readFileSync(path, "utf8"));
  if (
    new URL(config.origin).origin !== config.origin ||
    !config.origin.startsWith("https://") ||
    typeof config.issuer !== "string" || !config.issuer ||
    typeof config.audience !== "string" || !config.audience ||
    !config.jwks.keys.length
  )
    throw Error("Invalid hosted identity configuration");
  const members = new Map<string, Source>();
  const sockets = new Set<string>();
  const ids = new Set<string>();
  for (const tenant of config.tenants) {
    if (
      !tenant.id ||
      ids.has(tenant.id) ||
      sockets.has(tenant.socket) ||
      !isAbsolute(tenant.socket) ||
      [tenant.recordings, tenant.terminalSocket].some(
        (path) => path !== undefined && !isAbsolute(path),
      )
    ) {
      throw Error(
        "Each tenant requires a distinct engine socket and absolute source paths",
      );
    }
    sockets.add(tenant.socket);
    ids.add(tenant.id);
    for (const member of tenant.members) {
      if (
        typeof member.subject !== "string" || !member.subject || typeof member.scope !== "string" ||
        members.has(member.subject) ||
        !/^[a-z0-9._-]{1,64}$/.test(member.scope)
      )
        throw Error("Invalid or ambiguous membership");
      members.set(member.subject, {
        socket: tenant.socket,
        scope: member.scope,
        recordings: tenant.recordings,
        terminalSocket: tenant.terminalSocket,
      });
    }
  }
  const keys = createLocalJWKSet(config.jwks);
  return {
    origin: config.origin,
    async authorize(header: string | undefined) {
      if (!header?.startsWith("Bearer ")) return;
      try {
        const { payload } = await jwtVerify(header.slice(7), keys, {
          algorithms: ["RS256", "ES256"],
          typ: "at+jwt",
          issuer: config.issuer,
          audience: config.audience,
          requiredClaims: ["sub", "exp", "iat"],
        });
        const source = members.get(payload.sub!);
        if (source) return { source, expires: payload.exp! * 1000 };
      } catch {
        return;
      }
    },
  };
}
