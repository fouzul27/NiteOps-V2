#!/usr/bin/env python3
"""
NitechSpark Cryptographic License Verification Guard
Embedded verification logic for client software.
Verifies digital signatures and enforces expiration dates.
"""

import base64
import json
import os
import sys
from datetime import datetime, timezone
from cryptography.hazmat.primitives.asymmetric import padding
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.exceptions import InvalidSignature

# Embedded Vendor Public Key (Signed by NitechSpark)
VENDOR_PUBLIC_KEY_PEM = b"""-----BEGIN PUBLIC KEY-----
MIICIjANBgkqhkiG9w0BAQEFAAOCAg8AMIICCgKCAgEAtUZEmGFTThPJG6W5SxwR
qFR5tsjIbno+2yAwYQ1XNjzyB6dLuGwMQ22rmIXKyum959ir1qu8N2mSFBKHTadc
unXV2Xh45Id4IWhXkV1mgJgKCrN51i0UU8Xt7BvHaqGybAKDaafCdIR6YQDaTWYK
0fpfauxESb67SAEURVbVySO3dhjQprGxWKRv6ZJUP2bzNjIvLUDs/v5Xgrk3SQOf
kAqR6FoORaTT8hJEmUMDcGKdiZuCh2jFdRwBwb+LvpwDtDuOf5nt9vrbj5AcE5mz
KDS32URvVuSjarcvUmRXzuq1alG0I2EU/eNC7Waym/xFQkB2yixxgJHixxPPHR+t
GydEAAngMQThM63VNlALvoj2fseIDA0a9g7e+oa24k9EEJP8OWudmp2l5PG/4O6H
omuPyv4f0jwXho1r3GpEhl44UeZjQM5zm73zYgDon5/0dLMxVr1CnTApLpwWiPRl
cCdYV55tHz46qkNF5NW7iLvqjZqnFsSXZAmlLdszpgjdqS4lbfGz2aZ0zyAAD5WK
UyxiDZ9h2+rwRhcLW5JzI80RJajIcNntN8LPiOKEjVCPwfo+Shp/gDvHM4RoJps1
m6fEK4XbXWi7vFqdtI9Rd0CI0vyNDyqWGuoDlwSIJq5yMvexoVfQzomwHwZfaPIK
By6EZrihrNLEXJQH7Cuin98CAwEAAQ==
-----END PUBLIC KEY-----"""

class LicenseStatus:
    def __init__(self, is_valid: bool, client_name: str, client_id: str, expires_at: datetime, days_remaining: int, error_msg: str = ""):
        self.is_valid = is_valid
        self.client_name = client_name
        self.client_id = client_id
        self.expires_at = expires_at
        self.days_remaining = days_remaining
        self.error_msg = error_msg

def verify_license_file(license_file_path: str) -> LicenseStatus:
    if not os.path.exists(license_file_path):
        return LicenseStatus(
            is_valid=False,
            client_name="Unknown",
            client_id="Unknown",
            expires_at=datetime.min,
            days_remaining=0,
            error_msg=f"License file not found: {license_file_path}. Valid license required."
        )

    try:
        with open(license_file_path, "r", encoding="utf-8") as f:
            full_data = json.load(f)

        license_data = full_data.get("license_data")
        sig_base64 = full_data.get("signature_base64")

        if not license_data or not sig_base64:
            return LicenseStatus(False, "", "", datetime.min, 0, "Corrupt license file structure.")

        # Canonicalize JSON string for verification
        canonical_json = json.dumps(license_data, sort_keys=True, separators=(',', ':')).encode('utf-8')
        signature = base64.b64decode(sig_base64)

        # Verify signature with embedded vendor public key
        public_key = serialization.load_pem_public_key(VENDOR_PUBLIC_KEY_PEM)
        public_key.verify(
            signature,
            canonical_json,
            padding.PSS(
                mgf=padding.MGF1(hashes.SHA256()),
                salt_length=padding.PSS.MAX_LENGTH
            ),
            hashes.SHA256()
        )

        # Signature is VALID - now verify dates
        expires_str = license_data.get("expires_at_utc")
        expires_dt = datetime.strptime(expires_str, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
        now_dt = datetime.now(timezone.utc)

        days_remaining = (expires_dt - now_dt).days

        if now_dt > expires_dt:
            return LicenseStatus(
                is_valid=False,
                client_name=license_data.get("client_name", ""),
                client_id=license_data.get("client_id", ""),
                expires_at=expires_dt,
                days_remaining=days_remaining,
                error_msg=f"LICENSE EXPIRED on {expires_str}. Please contact NitechSpark Technologies to renew your annual license."
            )

        return LicenseStatus(
            is_valid=True,
            client_name=license_data.get("client_name", ""),
            client_id=license_data.get("client_id", ""),
            expires_at=expires_dt,
            days_remaining=days_remaining
        )

    except InvalidSignature:
        return LicenseStatus(False, "", "", datetime.min, 0, "SECURITY ALERT: Cryptographic signature mismatch! License has been tampered with.")
    except Exception as e:
        return LicenseStatus(False, "", "", datetime.min, 0, f"License validation error: {e}")
