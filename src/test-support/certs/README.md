Certificates for tests only. The keys are public and protect nothing: never trust `ca.pem`.

- `ca.pem` signed both certificates below. Its key was thrown away.
- `server.pem`, `server.key`: for local HTTPS test servers (`localhost`).
- `client.pem`, `client.key`: a client certificate. `client.p12` is the same one, with the passphrase `test-passphrase`.
- `stranger.pem`, `stranger.key`: a client certificate that `ca.pem` did not sign.
