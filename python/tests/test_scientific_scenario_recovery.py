"""Inert synthetic transcript controls. These tests do not run or qualify Disco."""

from copy import deepcopy
import hashlib
import json
from pathlib import Path
import sys
import unittest
from uuid import UUID

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "tools"))
import scientific_scenario_recovery as evidence
sys.path.pop(0)


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


SESSION, PROJECT, JOB, OWNER, LIBRARY = [str(UUID(int=i)) for i in range(1, 6)]
PROJECT_ROW = dict(project_uuid=PROJECT, project_path="/synthetic")
ACCEPTED = dict(job_uuid=JOB, session_id=SESSION, request_id=1, status=202)
IMPORT = dict(source_sha256=evidence._SOURCE, managed_library_uuid=LIBRARY,
              epochs=63, cells=2, protocols=1, expected_restoration_warning=[{
                  "code": "experiment_identity_restored",
                  "parser_uuid": "7303cabc-2bad-5760-b821-331c4bd35bb3",
                  "source_uuid": "f9b52dce-2d76-5a3a-b5c1-511cf6b2022a",
              }])


def session():
    return dict(session_id=SESSION, launcher=dict(pid=10), records=[
        dict(pid=10, ppid=9, created=1),
        dict(pid=11, ppid=10, created=2, ports=[5678]),
        dict(pid=12, ppid=11, created=3, executable="/runtime/python"),
        dict(pid=13, ppid=12, created=4, executable="/runtime/python"),
        dict(pid=14, ppid=12, created=5, executable="/runtime/mysqld"),
    ])


def barrier():
    child = dict(pid=13, created=4, kernel_created=4,
                 executable_path_sha256=digest("/runtime/python"))
    lease = dict(device="1", inode="2", uid=501, mode=420, child_fd=3, monitor_fd=4,
                 exclusive_probe_denied=True, child_kernel_lock_ownership_proven=False,
                 path_sha256=digest("/synthetic/.app-state-session.lock"))
    witness = dict(job_uuid=JOB, session_id=SESSION, project_uuid=PROJECT, child=child,
                   source_sha256=evidence._SOURCE, child_connection_id=8, helper_connection_id=7,
                   monitor_pid=12, database_pid=14, child_endpoint=["127.0.0.1", 1234, "127.0.0.1", 4321],
                   wait_state="User lock", wait_query_sha256=digest(evidence._QUERY), lease=lease,
                   elapsed_seconds=6, remaining_seconds=14)
    hold = dict(instance_uuid=LIBRARY, connection_id=7, database_pid=14, port=4321,
                remaining_seconds=19)
    release = dict(lock_release_confirmed=True, connection_closed=True, reason="commanded",
                   deadline_expired=False, acquisition_attempted=True, release_elapsed_seconds=9)
    events = [dict(hold=hold), dict(witness=witness), dict(release=release)]
    return dict(import_barrier=dict(child=child, helper_identity=dict(uid=501)),
                barrier_witness=witness), events


class TranscriptTests(unittest.TestCase):
    def test_bad_or_unrecognized_transcripts_use_safe_code(self):
        for unit in [*evidence._SPECS, "/sensitive/path", None, []]:
            with self.assertRaisesRegex(ValueError, "^recovery_evidence$"):
                evidence.validate_recovery(unit, {}, {}, {})

    def test_refusal_is_one_continuous_job_and_lock(self):
        lock = dict(device=1, inode=2, uid=501, links=1, mode=420)
        strict = dict(status=409, ready=False, busy=True)
        step = dict(**IMPORT, accepted=ACCEPTED, strict_drain=strict,
                    lock_held_before_import_and_through_refusal=True, commanded_release=True)

        def hold(seconds):
            return dict(held=True, lock=lock.copy(), remaining_seconds=seconds)

        common = dict(session_id=SESSION, application_version="0.2.17", source_commit="1"*40)
        health = dict(root=dict(**common, pid=11, project_uuid=None, project_path=None),
                      child=dict(**common, pid=12, **PROJECT_ROW))
        job = dict(job_uuid=JOB, owner_run_id=OWNER, source_sha256=evidence._SOURCE,
                   status="checking_duplicates", monitor_alive=True, catalog_committed=False,
                   job_warnings=[])
        before = dict(hold=hold(35), health=health, job=job)
        after = dict(deepcopy(before), hold=hold(32))
        refusal = dict(**strict, drain_attempts=1, delivery_uncertain=False, before=before, after=after)
        release = dict(lock=lock, lock_released=True, reason="commanded",
                       drain_attempts=1, delivery_uncertain=False)
        events = [hold(43), hold(40), dict(evidence=refusal), hold(31), release]
        receipt = dict(candidate_commit=common["source_commit"], writer_refusal=refusal)
        args = (receipt, session(), PROJECT_ROW, step, events)
        evidence._writer(*args)
        for row, key, bad in [(after["job"], "owner_run_id", JOB), (job, "job_warnings", ["warning"]),
                              (release, "reason", "expired"), (refusal, "drain_attempts", True),
                              (refusal, "delivery_uncertain", True), (after["hold"]["lock"], "inode", 3),
                              (health["child"], "pid", 11), (release, "lock_released", False)]:
            with self.subTest(key=key):
                original, row[key] = row[key], bad
                with self.assertRaises(ValueError):
                    evidence._writer(*args)
                row[key] = original

    def test_lease_is_corroboration_and_release_is_bounded(self):
        receipt, events = barrier()
        args = (receipt, session(), PROJECT_ROW, dict(accepted=ACCEPTED), events, False)
        evidence._witness(*args)
        w = receipt["barrier_witness"]
        release = events[-1]["release"]
        for row, key, bad in [(w, "child_connection_id", 7), (w, "wait_query_sha256", "a"*64),
                              (w["lease"], "child_kernel_lock_ownership_proven", True),
                              (w["child"], "kernel_created", 9), (w, "elapsed_seconds", float("nan")),
                              (release, "deadline_expired", True), (release, "release_elapsed_seconds", 20),
                              (release, "release_elapsed_seconds", 5), (w, "job_uuid", OWNER)]:
            with self.subTest(key=key):
                original, row[key] = row[key], bad
                with self.assertRaises(ValueError):
                    evidence._witness(*args)
                row[key] = original
        with self.assertRaises(ValueError):
            evidence._witness(*args[:-1], True)

    def test_exact_fault_claim_and_retirement(self):
        receipt, events = barrier()
        result = events[-1]
        monitor = session()["records"][2]
        marker = json.dumps(dict(gate="a"*64, session=SESSION, project=PROJECT,
                                 monitor=12, birth=3, job=JOB))
        common = dict(job_uuid=JOB, project_uuid=PROJECT, session_id=SESSION, database_pid=14)
        fault = dict(**common, monitor_pid=12, child_pid=13, child_fd=3, child_connection_id=8,
                     decision_seconds=7, post_seconds=8, monitor_absent=True, recovery_required=True,
                     child_reparented=True, database_reparented=True, exclusive_probe_denied=True,
                     sole_owned_holder=True, descriptor_verified=True, wait_state="User lock",
                     claim_sha256=digest(marker))
        retired = dict(**common, child_absent=True, lease_acquired=True, authorization_status=409,
                       drain_status=409, clean_shutdown=True, database_absent=True,
                       stale_service_removed=True, progress_sha256="b"*64)
        result.update(fault=fault, retirement=retired)
        job = dict(job_uuid=JOB, owner_run_id=OWNER, source_sha256=evidence._SOURCE)
        step = dict(job=job, monitor_interrupted=True, child_commit_verified=True,
                    monitor_pid=12, progress_sha256="b"*64)
        receipt["import_barrier"].update(recovery_attempted=True)
        receipt.update(gate_sha256="a"*64, recovery_control=receipt["import_barrier"],
                       recovery_job=job, recovery_result=result, recovery_prerequisites=[])
        gate = dict(recovery_prerequisites=[])
        args = (receipt, gate, marker.encode(), monitor, step, result)
        evidence._fault(*args)
        for row, key, bad in [(fault, "sole_owned_holder", False), (monitor, "created", 4),
                              (fault, "child_fd", 5), (fault, "decision_seconds", 5),
                              (fault, "post_seconds", 10), (retired, "drain_status", 200),
                              (retired, "database_absent", False), (step, "progress_sha256", "a"*64)]:
            with self.subTest(key=key):
                original, row[key] = row[key], bad
                with self.assertRaises(ValueError):
                    evidence._fault(*args)
                row[key] = original
        with self.assertRaises(ValueError):
            evidence._fault(receipt, gate, marker.encode()+b" ", monitor, step, result)
