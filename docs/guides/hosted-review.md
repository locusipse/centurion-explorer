# Hosted review behind an authenticated gateway

Keep Explorer on loopback beside the HTTPS gateway. Configure the gateway to sign reviewers in with your identity provider, request an access token for Explorer, and replace the upstream Authorization header with that token on each request. Forward the public Host header and disable buffering for event streams. The provider must issue signed JWT access tokens with type `at+jwt`, subject, issuer, audience, issued-at and expiry. Explorer verifies RS256 or ES256 signatures with the public keys in its operator-managed policy.

Set `EXPLORER_HOSTED_CONFIG` to an absolute JSON file owned by the deployment operator. Each tenant has its own engine socket. A member's scope selects the runs the engine permits that principal to read. Configure terminal and recording sources separately per tenant when available.

```json
{
  "origin": "https://explorer.example.org",
  "issuer": "https://identity.example.org",
  "audience": "centurion-explorer",
  "jwks": { "keys": [] },
  "tenants": [{
    "id": "example",
    "socket": "/srv/example/engine.sock",
    "members": [{ "subject": "reviewer-id-from-issuer", "scope": "local" }]
  }]
}
```

Populate `jwks.keys` with the issuer's public signing keys before starting the service. Rotate keys and membership by replacing the file atomically. Requests reread the policy. An open history stream renews within 30 seconds and closes by token expiry. Use the ordinary run and event URLs for links from CI.

