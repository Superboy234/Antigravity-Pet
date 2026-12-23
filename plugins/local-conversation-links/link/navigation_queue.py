"""Durable claims and per-request receipts for the legacy local URI inbox."""
import math
import time
import uuid

from common import atomic, data, parse, read
from navigate import navigation_result

RECEIPT_RETENTION_SECONDS = 7 * 86400
# claim_next() runs on the broker's UI thread, so one poll does bounded work:
# how many newer requests are compared with a pending one, and how many
# superseded requests are answered before the next poll continues.
COALESCE_LOOKAHEAD = 64
COALESCE_BATCH = 16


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


def checked(req, rid, now):
    """Target of a well-formed request, and whether it is recent enough to dispatch."""
    cid = target(req, rid)
    at = req.get('at')
    if type(at) not in (int, float) or not math.isfinite(at) or at > now + 5:
        raise ValueError('invalid-request')
    return cid, now - at <= 120


def pending_target(file, now):
    """(target,) of an inbox request that would be dispatched as it stands, else None."""
    if not request_id(file.stem) or file.is_symlink():
        return None
    if (data() / 'results' / file.name).exists() or (data() / 'in-flight' / file.name).exists():
        return None
    try:
        cid, fresh = checked(read(file, None), file.stem, now)
    except (ValueError, OverflowError):
        return None
    return (cid,) if fresh else None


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
    pending = [file for _, file in sorted(candidates)]
    targets = {}
    superseded = 0

    def pending_at(position):
        if position not in targets:
            targets[position] = pending_target(pending[position], now)
        return targets[position]

    for position, file in enumerate(pending):
        if not request_id(file.stem) or file.is_symlink() or (data() / 'results' / file.name).exists():
            file.unlink(missing_ok=True)
            continue
        claim = data() / 'in-flight' / file.name
        claim.parent.mkdir(parents=True, exist_ok=True)
        if claim.exists():
            file.unlink(missing_ok=True)
            continue
        # Only the newest pending request for a target is dispatched, in its
        # own place in the queue. An older duplicate is answered right here.
        newer = range(position + 1, min(position + 1 + COALESCE_LOOKAHEAD, len(pending)))
        wanted = pending_at(position) if newer else None
        if wanted is not None and any(pending_at(other) == wanted for other in newer):
            try:
                finish(file, wanted[0], navigation_result('failed', 'superseded'))
            except OSError:
                return None
            superseded += 1
            if superseded >= COALESCE_BATCH:
                return None
            continue
        try:
            file.rename(claim)
        except FileNotFoundError:
            continue
        try:
            cid, fresh = checked(read(claim, None), claim.stem, now)
        except (ValueError, OverflowError):
            reject(claim, None, 'invalid-request')
            return None
        if not fresh:
            reject(claim, cid, 'request-expired')
            return None
        return claim, cid
    return None
