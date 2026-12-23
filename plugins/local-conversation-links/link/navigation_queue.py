"""Durable claims and per-request receipts for the legacy local URI inbox."""
import math
import time
import uuid

from common import atomic, data, parse, read
from navigate import navigation_result

RECEIPT_RETENTION_SECONDS = 7 * 86400


def prune_receipts(now=None):
    cutoff = (time.time() if now is None else now) - RECEIPT_RETENTION_SECONDS
    root = data()
    for receipt in (root / 'results').glob('*.json'):
        if not request_id(receipt.stem) or receipt.is_symlink():
            continue
        if (root / 'inbox' / receipt.name).exists() or (root / 'in-flight' / receipt.name).exists():
            continue
        try:
            if receipt.stat().st_mtime < cutoff:
                receipt.unlink(missing_ok=True)
        except OSError:
            continue


def request_id(value):
    try:
        candidate = uuid.UUID(value)
        return value if value in (candidate.hex, str(candidate)) else None
    except (TypeError, ValueError, AttributeError):
        return None


def target(req, rid):
    if not isinstance(req, dict) or req.get('id') != rid:
        raise ValueError('invalid-request')
    if req.get('kind') == 'new' and req.get('cid') is None:
        return None
    if req.get('kind') == 'conversation':
        return parse('agy-local://conversation/' + str(req.get('cid')))
    raise ValueError('invalid-request')


def finish(claim, cid, result):
    rid = claim.stem
    answer = {'request': rid, 'cid': cid, **result, 'at': time.time()}
    atomic(data() / 'results' / claim.name, answer)
    atomic(data() / 'last-result.json', answer)
    claim.unlink(missing_ok=True)


def reject(claim, cid, code):
    """Record a claimed request that is not dispatched."""
    try:
        finish(claim, cid, navigation_result('failed', code))
    except OSError:
        # Nothing revisits in-flight before the next broker start. Hand the
        # request back so that a later poll records it instead.
        try:
            claim.rename(data() / 'inbox' / claim.name)
        except OSError:
            pass


def recover_claims():
    for claim in (data() / 'in-flight').glob('*.json'):
        if not request_id(claim.stem) or claim.is_symlink():
            claim.unlink(missing_ok=True)
            continue
        if (data() / 'results' / claim.name).exists():
            claim.unlink(missing_ok=True)
            continue
        try:
            cid = target(read(claim, None), claim.stem)
        except ValueError:
            cid = None
        finish(claim, cid, navigation_result('unknown', 'broker-interrupted'))


def claim_next(now=None):
    now = time.time() if now is None else now
    inbox = data() / 'inbox'
    candidates = []
    for file in inbox.glob('*.json'):
        try:
            candidates.append((file.stat().st_mtime_ns, file))
        except FileNotFoundError:
            continue
    for _, file in sorted(candidates):
        if not request_id(file.stem) or file.is_symlink() or (data() / 'results' / file.name).exists():
            file.unlink(missing_ok=True)
            continue
        claim = data() / 'in-flight' / file.name
        claim.parent.mkdir(parents=True, exist_ok=True)
        if claim.exists():
            file.unlink(missing_ok=True)
            continue
        try:
            file.rename(claim)
        except FileNotFoundError:
            continue
        req = read(claim, None)
        try:
            cid = target(req, claim.stem)
            at = req.get('at')
            if type(at) not in (int, float) or not math.isfinite(at) or at > now + 5:
                raise ValueError('invalid-request')
        except (ValueError, OverflowError):
            reject(claim, None, 'invalid-request')
            return None
        if now - at > 120:
            reject(claim, cid, 'request-expired')
            return None
        return claim, cid
    return None
