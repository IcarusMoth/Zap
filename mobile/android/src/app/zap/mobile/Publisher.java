package app.zap.mobile;

import java.util.Base64;
import org.bouncycastle.math.ec.rfc8032.Ed25519;

/** Verify using the same implementation on Android and the JVM. AndroidKeyStore cannot import these public keys. */
final class Publisher {
    static boolean signed(String pinnedKey, byte[] payload, byte[] signature) {
        // Our fixed RFC 8410 SubjectPublicKeyInfo pins contain a 12-byte prefix and a 32-byte key.
        byte[] encoded = Base64.getDecoder().decode(pinnedKey);
        return encoded.length == 12 + Ed25519.PUBLIC_KEY_SIZE && signature.length == Ed25519.SIGNATURE_SIZE &&
            Ed25519.verify(signature,0,encoded,12,payload,0,payload.length);
    }
}
