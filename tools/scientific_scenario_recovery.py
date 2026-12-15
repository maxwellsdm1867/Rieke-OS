"""Offline, read-only validation of retained writer and interrupted-import evidence.

The caller authenticates gate and receipt bytes and validates the common workflow.
Nothing here opens a path, contacts a service, or authorizes fault injection.
"""

import hashlib
import json
import math
import re
from datetime import datetime
from uuid import UUID


_WRITER = "C.active-writer-drain"
_BARRIER = "D1.import-barrier-feasibility"
_RECOVERY = "D2.interrupted-monitor-recovery"
_SOURCE = "14db92bf5470552e2ccd0a1f1125d89ca1ff38a2943934dc84718549054233e9"
_QUERY = "SELECT GET_LOCK('recording_workspace_import', 30)"
_WAIT = ["owned-import-advisory-lock", "scoped-import-wait-observation"]
_FAULT = ["single-owned-project-monitor-sigterm", "recovery-health-and-drain",
          "owned-native-database-retirement"]
_SPECS = {
    _WRITER: (4, "writer-drain", "writer-drain-import",
              ["owned-recording-flock", "strict-root-drain-once"]),
    _BARRIER: (7, "import-barrier-feasibility", "import-barrier-feasibility", _WAIT),
    _RECOVERY: (8, "interrupted-recovery", "interrupted-import", _WAIT + _FAULT),
}


def _require(condition):
    if not condition:
        raise ValueError("recovery_evidence")


def _encoded(value):
    return json.dumps(value, sort_keys=True, allow_nan=False, separators=(",", ":")).encode()


def _match(row, **expected):
    # Typed JSON equality excludes bool-as-int and nonfinite timestamps.
    _require(_encoded({key: row[key] for key in expected}) == _encoded(expected))


def _digest(data):
    return hashlib.sha256(data).hexdigest()


def _sha(value):
    _require(re.fullmatch("[a-f0-9]{64}", value))
    return value


def _uuid(value):
    _require(str(UUID(value)) == value and UUID(value).int)
    return value


def _number(value):
    _require(type(value) in (int, float) and math.isfinite(value) and value > 0)
    return value


def _integer(value):
    _require(type(value) is int and value > 0)
    return value


def _step(receipt, index, name):
    check = receipt["checks"][index]
    _match(check, name=name, status="passed")
    return check["evidence"]


def _process(session, pid):
    process, = [row for row in session["records"] if row["pid"] == _integer(pid)]
    _number(process["created"])
    return process


def _app(session):
    return _process(session, session["launcher"]["pid"])


def _imported(row):
    _uuid(row["managed_library_uuid"])
    _match(row, source_sha256=_SOURCE, epochs=63, cells=2, protocols=1,
           expected_restoration_warning=[{
               "code": "experiment_identity_restored",
               "parser_uuid": "7303cabc-2bad-5760-b821-331c4bd35bb3",
               "source_uuid": "f9b52dce-2d76-5a3a-b5c1-511cf6b2022a",
           }])


def _transcript(unit, receipt, gate, session):
    writer = unit == _WRITER
    key = "writer_control" if writer else "import_barrier"
    config, control = gate[key], receipt[key]
    runtime = config["source_runtime"]
    _match(config, source_sha256=_SOURCE)
    _match(runtime, version="3.11.13", psutil_version="7.2.2")
    _sha(runtime["python_sha256"])
    _require(runtime["psutil_files"])
    keys = {"nonce_sha256", "events", "errors", "pid", "helper_identity", "exit", "released"}
    keys.update({"drain_attempted"} if writer else {"helper_anchor", "inspector_exit_unconfirmed", "child"})
    if unit == _RECOVERY:
        keys.add("recovery_attempted")
    _require(set(control) == keys)
    _match(control, errors=[], released=True, exit={"code": 0, "signal": None})
    helper = control["helper_identity"]
    _match(helper, pid=_integer(control["pid"]), executable=runtime["python_realpath"],
           psutil_version=runtime["psutil_version"], parent=_integer(_app(session)["ppid"]))
    _number(helper["created"])
    _require(all(row["pid"] != helper["pid"] for row in session["records"]))
    if writer:
        # The helper requires the exact 409 error string before emitting the
        # reduced refusal transcript. The raw HTTP response is not retained.
        _require(gate["harness_files"]["tools/organization_fault_controls.py"] ==
                 "bdb258e893125ab6fb81df2d30d279cb3e9a9dcfb1592ba5a7ce5a2a9a692b77")
        _match(helper, version=runtime["version"])
        _match(control, drain_attempted=True)
        _match(receipt, writer_source_runtime={k: runtime[k] for k in
               ("version", "python_sha256", "psutil_version", "psutil_files")})
        states = ["held", "held", "refused", "held", "released"]
    else:
        _match(config, schema_version=1, hold_seconds=20, witness_seconds=10,
               lock_name="recording_workspace_import", wait_query=_QUERY,
               wait_state="User lock", driver_init_sql=["SET NAMES utf8mb4"])
        _match(config["driver"], name="pymysql", version="1.2.3")
        _require(config["driver"]["files"])
        _match(helper, python_version=runtime["version"], driver_version="1.2.3")
        _integer(helper["uid"])
        _match(receipt, barrier_source_runtime=dict(python_sha256=runtime["python_sha256"],
               driver_files=config["driver"]["files"], driver_version=helper["driver_version"]))
        _match(control, inspector_exit_unconfirmed=False, helper_anchor=dict(
            pid=helper["pid"], parent=helper["parent"], created=helper["created"],
            identity_verified=True))
        states = ["held", "witnessed", "recovered" if unit == _RECOVERY else "released"]
    events = control["events"]
    _require(len(events) == len(states))
    if writer:
        fields = ["helper held lock remaining_seconds", "held lock remaining_seconds", "evidence",
                  "held lock remaining_seconds", "reason drain_attempts delivery_uncertain lock_released lock"]
    else:
        fields = ["helper hold", "witness", "release fault retirement" if unit == _RECOVERY else "release"]
    for i, state in enumerate(states):
        _require(set(events[i]) == {"version", "sequence", "state", "nonce_sha256", *fields[i].split()})
        _match(events[i], version=1, sequence=i+1, state=state,
               nonce_sha256=_sha(control["nonce_sha256"]))
    _match(events[0], helper=helper)
    return events


def _writer(r, session, project, step, events):
    _imported(step)
    refusal = r["writer_refusal"]
    strict = dict(status=409, ready=False, busy=True)
    _match(step, strict_drain=strict, lock_held_before_import_and_through_refusal=True,
           commanded_release=True)
    _match(events[2], evidence=refusal)
    _match(r, writer_refusal=dict(**strict, drain_attempts=1, delivery_uncertain=False,
                                  before=refusal["before"], after=refusal["after"]))
    before, after = refusal["before"], refusal["after"]
    lock = events[0]["lock"]
    for key in ("device", "inode", "uid"):
        _integer(lock[key])
    _match(lock, links=1, mode=420)
    remaining = 45
    for hold in (events[0], events[1], before["hold"], after["hold"], events[3]):
        _match(hold, held=True, lock=lock)
        seconds = _number(hold["remaining_seconds"])
        _require(seconds < remaining)
        remaining = seconds
    _require(before["hold"]["remaining_seconds"] >= 25)
    _match(events[4], lock=lock, lock_released=True, reason="commanded",
           drain_attempts=1, delivery_uncertain=False)
    _match(after, job=before["job"], health=before["health"])
    _uuid(before["job"]["owner_run_id"])
    _match(before["job"], job_uuid=step["accepted"]["job_uuid"], source_sha256=_SOURCE,
           status="checking_duplicates", monitor_alive=True, catalog_committed=False,
           job_warnings=[])
    parent = _app(session)
    for role in ("root", "child"):
        health = before["health"][role]
        _match(health, source_commit=r["candidate_commit"], application_version="0.2.17",
               session_id=session["session_id"],
               project_uuid=project["project_uuid"] if role == "child" else None,
               project_path=project["project_path"] if role == "child" else None)
        process = _process(session, health["pid"])
        _match(process, ppid=parent["pid"])
        _require(process["pid"] != parent["pid"])
        parent = process


def _witness(r, session, project, step, events, recovery):
    hold, witness = events[0]["hold"], r["barrier_witness"]
    _uuid(hold["instance_uuid"])
    _match(events[1], witness=witness)
    _match(witness, job_uuid=step["accepted"]["job_uuid"], source_sha256=_SOURCE,
           session_id=session["session_id"], project_uuid=project["project_uuid"],
           database_pid=hold["database_pid"], helper_connection_id=_integer(hold["connection_id"]),
           wait_state="User lock", wait_query_sha256=_digest(_QUERY.encode()))
    _require(_integer(witness["child_connection_id"]) != hold["connection_id"])
    port = _integer(hold["port"])
    local = _integer(witness["child_endpoint"][1])
    _require(port <= 65535 and local <= 65535 and local != port)
    _match(witness, child_endpoint=["127.0.0.1", local, "127.0.0.1", port])
    lease = witness["lease"]
    for key in ("device", "inode"):
        _require(re.fullmatch("[1-9][0-9]*", lease[key]))
    _integer(lease["monitor_fd"])
    _integer(lease["child_fd"])
    path = project["project_path"] + "/.app-state-session.lock"
    _match(lease, uid=r["import_barrier"]["helper_identity"]["uid"], mode=420,
           path_sha256=_digest(path.encode()), exclusive_probe_denied=True,
           child_kernel_lock_ownership_proven=False)
    monitor = _process(session, witness["monitor_pid"])
    root = _process(session, monitor["ppid"])
    _match(root, ppid=_app(session)["pid"])
    child = _process(session, witness["child"]["pid"])
    database = _process(session, hold["database_pid"])
    _require(len({x["pid"] for x in (_app(session), root, monitor, child, database)}) == 5)
    _require(database["executable"].endswith("/mysqld"))
    parent = 1 if recovery else monitor["pid"]
    _match(database, ppid=parent)
    # A periodic inventory can end with the last pre-exit importer row.
    # Only the synchronous fault witness below can establish adoption.
    if recovery and child["ppid"] == monitor["pid"]:
        _match(events[2]["fault"], child_pid=child["pid"], monitor_pid=monitor["pid"],
               child_reparented=True, monitor_absent=True, descriptor_verified=True)
        _match(events[2]["retirement"], child_absent=True, lease_acquired=True)
        _match(child, ppid=monitor["pid"], executable=monitor["executable"])
    else:
        _match(child, ppid=parent, executable=monitor["executable"])
    _match(witness["child"], created=child["created"], kernel_created=child["created"],
           executable_path_sha256=_digest(child["executable"].encode()))
    _match(r["import_barrier"], child=witness["child"])
    elapsed = _number(witness["elapsed_seconds"])
    remaining = _number(witness["remaining_seconds"])
    _require(elapsed < 10 and remaining < _number(hold["remaining_seconds"]) <= 20)
    _require(math.isclose(elapsed + remaining, 20, abs_tol=0.01))
    release = events[2]["release"]
    _match(release, lock_release_confirmed=True, connection_closed=True, reason="commanded",
           deadline_expired=False, acquisition_attempted=True)
    _require(elapsed <= _number(release["release_elapsed_seconds"]) < 20)
    return monitor


def _fault(r, gate, marker, monitor, step, result):
    _match(r, recovery_control=r["import_barrier"], recovery_result=result,
           recovery_prerequisites=gate["recovery_prerequisites"])
    _match(r["recovery_control"], recovery_attempted=True)
    w, fault, retirement = r["barrier_witness"], result["fault"], result["retirement"]
    claim = dict(gate=_sha(r["gate_sha256"]), session=w["session_id"], project=w["project_uuid"],
                 monitor=monitor["pid"], birth=monitor["created"], job=w["job_uuid"])
    # The one-shot marker is written by json.dumps in this exact order.
    _require(type(marker) is bytes and marker == json.dumps(claim).encode())
    common = dict(session_id=w["session_id"], project_uuid=w["project_uuid"],
                  job_uuid=w["job_uuid"], database_pid=w["database_pid"])
    _match(fault, **common, monitor_pid=monitor["pid"], child_pid=w["child"]["pid"],
           child_connection_id=w["child_connection_id"], child_fd=w["lease"]["child_fd"],
           monitor_absent=True, recovery_required=True, child_reparented=True,
           database_reparented=True, exclusive_probe_denied=True, sole_owned_holder=True,
           descriptor_verified=True, wait_state="User lock", claim_sha256=_digest(marker))
    decision = _number(fault["decision_seconds"])
    _require(w["elapsed_seconds"] <= decision < 10)
    _require(decision <= _number(fault["post_seconds"]) <= result["release"]["release_elapsed_seconds"])
    _match(retirement, **common, child_absent=True, lease_acquired=True, authorization_status=409,
           drain_status=409, clean_shutdown=True, database_absent=True, stale_service_removed=True)
    job = dict(job_uuid=w["job_uuid"], owner_run_id=_uuid(r["recovery_job"]["owner_run_id"]),
               source_sha256=_SOURCE)
    _match(r, recovery_job=job)
    _match(step, job=job, monitor_interrupted=True, child_commit_verified=True,
           monitor_pid=monitor["pid"], progress_sha256=_sha(retirement["progress_sha256"]))
    return retirement


def _history(r, retirement, monitor):
    first, second = r["process_sessions"]
    bindings = r["recovery_service_bindings"]
    _require(len(bindings) == 2 and bindings[0]["pid"] == monitor["ppid"])
    for session, binding in zip((first, second), bindings):
        app = _app(session)
        backend = _process(session, binding["pid"])
        _match(backend, ppid=app["pid"], ports=[_integer(binding["port"])])
        _match(binding, session_id=session["session_id"], created=backend["created"],
               root_pid=app["pid"], root_created=app["created"], owned_loopback_listener=True,
               source_commit=r["candidate_commit"], application_version="0.2.17")
    scans = r["recovery_scans"]
    _match(scans, failed=0, pending=0, refused=1, observed=_integer(scans["idle"]) + 1)
    quit_row = _step(r, 5, "first-quit")
    _match(quit_row, root_service_record_removed=False)
    exit_row = quit_row["fault_exit"]
    _match(exit_row, clean=False, root_service_record_removed=False, services_closed=True,
           drafts_saved=False, preserved_view_sha256=_sha(r["initial_view_sha256"]),
           reason="The latest view could not be saved. The last saved view is retained.")
    reopened = _step(r, 6, "recovery-reopen")
    _imported(reopened)
    _uuid(reopened["protocol_uuid"])
    _match(reopened, **r["recovery_job"], project_uuid=retirement["project_uuid"],
           session_id=second["session_id"], status="interrupted", catalog_committed=True,
           requires_reconciliation=True, monitor_alive=False, diagnostics_verified=True,
           history_label="Imported · follow-up interrupted",
           replaced_fault_registry_sha256=_sha(exit_row["registry_sha256"]))
    requested = datetime.fromisoformat(exit_row["requested_at"].replace("Z", "+00:00"))
    interrupted = datetime.fromisoformat(reopened["interrupted_at"])
    _require(requested.utcoffset() is not None and requested < interrupted)
    hashes = reopened["hashes"]
    _match(hashes, progress=retirement["progress_sha256"])
    _require(len({_sha(hashes[k]) for k in ("job", "progress", "manifest", "child_job")}
                 | {_sha(retirement["monitor_job_sha256"])}) == 5)
    _match(_step(r, 13, "verify-tags"), verified=True)
    final = _step(r, 14, "final-quit")
    _match(final, root_service_record_removed=True)
    _require("fault_exit" not in final)


def _validate(unit, r, gate, artifacts):
    version, suffix, step_name, authority = _SPECS[unit]
    scenario = "interrupted-import-recovery-v1" if unit == _RECOVERY else suffix + "-v1"
    _match(gate, version=version, scenario=scenario, control_authority=authority)
    _match(r, format="disco-organization-" + suffix, version=1, scenario=scenario,
           execution_gate_version=version, candidate_commit=gate["candidate_commit"])
    if unit != _RECOVERY:
        _require("consumed.json" not in artifacts)
        _require(not any(k.startswith("recovery_") for k in (*r, *gate)))
    if unit == _WRITER:
        _require(not any(k.startswith(("barrier_", "import_barrier")) for k in (*r, *gate)))
    else:
        _require(not any(k.startswith("writer_") for k in (*r, *gate)))
    first, second = r["process_sessions"]
    _require(_uuid(first["session_id"]) != _uuid(second["session_id"]))
    project = _step(r, 3, "project")
    _uuid(project["project_uuid"])
    _match(project, project_path=r["fixture_root"] + "/home/projects/synthetic-project",
           existing_default_author_selected=True)
    step = _step(r, 4, step_name)
    accepted = r["writer_accepted" if unit == _WRITER else "barrier_accepted"]
    _match(step, accepted=accepted)
    _uuid(accepted["job_uuid"])
    _match(accepted, request_id=1, session_id=first["session_id"], status=202)
    events = _transcript(unit, r, gate, first)
    if unit == _WRITER:
        _writer(r, first, project, step, events)
        return
    monitor = _witness(r, first, project, step, events, unit == _RECOVERY)
    if unit == _BARRIER:
        _imported(step)
        _match(step, sql_wait_observed=True, own_lock_released=True, scientific_child_absent=True)
        _match(r, barrier_terminal=dict(terminal_complete=True, child_absent=True,
               monitor_alive=True, lease_acquirability_required=False))
    else:
        _require("barrier_terminal" not in r)
        _require(_digest(_encoded(gate["recovery_files"])) ==
                 "3610bf9ec14ef9d9e37ea8bb8b060d506807e9dfa1ef4a0003c07ca423a7c88c")
        retirement = _fault(r, gate, artifacts["consumed.json"], monitor, step, events[-1])
        _history(r, retirement, monitor)


def validate_recovery(unit, receipt, gate, artifacts):
    """Validate a C, D1 or D2 transcript. Never expose artifact values in errors."""
    try:
        _validate(unit, receipt, gate, artifacts)
    except (AttributeError, LookupError, OverflowError, RecursionError, TypeError, ValueError):
        raise ValueError("recovery_evidence") from None
