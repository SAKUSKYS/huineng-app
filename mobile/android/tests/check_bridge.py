"""Run the Android bridge on a host JDK with the project's cached android-all jar.

python -B -X utf8 mobile/android/tests/check_bridge.py
Use an assembled project or sibling huineng-app, huineng-platform and huineng-edge checkouts.
Add --live to also read three history ranges, minute coverage, hourly statistics, queue status, fire points and camera data on the local demo station at port 18741.
"""
import argparse
from contextlib import closing
from http.client import HTTPConnection
import json
import os
from pathlib import Path
import secrets
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Thread

TESTS = Path(__file__).resolve().parent
ROOT = TESTS.parents[2]
SRC = TESTS.parent / "app/src/main/java/cn/huinengkj/monitor"
TOOLS = ROOT / ".qa/android-tools"


def java_tool(name):
    home = os.environ.get("JAVA_HOME")
    local = TOOLS / "jdk-home.txt"
    if not home and local.is_file():
        home = local.read_text(encoding="utf-8-sig").strip()
    return str(Path(home) / "bin" / name) if home else name


def check(live):
    # Only the station fixture comes from the platform. Java sources and tools stay with the app.
    backend = ROOT if (ROOT / "server.py").is_file() else ROOT.parent / "huineng-platform"
    if not (backend / "server.py").is_file():
        raise SystemExit("未找到 server.py。请将 huineng-platform 与客户端仓库并列放置。")
    paths = [str(backend)]
    if not (backend / "gateway/__init__.py").is_file():
        edge = ROOT.parent / "huineng-edge"
        if not (edge / "gateway/__init__.py").is_file():
            raise SystemExit("服务端需要 gateway。请将 huineng-edge 与客户端仓库并列放置。")
        paths.append(str(edge))
    sys.path[:0] = paths
    from server import HOST, HuinengServer

    jar = TOOLS / "android.jar"
    if not jar.is_file():
        raise SystemExit("需要 .qa/android-tools/android.jar（android-all，含 org.json 实现）。")
    with TemporaryDirectory() as tmp:
        work = Path(tmp)
        classes = work / "classes"
        classes.mkdir()
        subprocess.run([java_tool("javac"), "-encoding", "UTF-8", "-d", classes, "-cp", jar,
                        SRC / "StationPolicy.java", SRC / "StationBridge.java", SRC / "SwitchRequest.java",
                        SRC / "AlarmTasks.java", SRC / "WidgetSnapshot.java", TESTS / "NotificationDataTest.java",
                        SRC / "InspectionAccess.java", SRC / "AlarmDelta.java", SRC / "AlarmReminders.java",
                        SRC / "DeviceTagReader.java", TESTS / "DeviceTagTest.java",
                        TESTS / "AlarmDeltaTest.java",
                        TESTS / "host/android/os/SystemClock.java",
                        TESTS / "StationPolicyTest.java", TESTS / "StationHistoryTest.java"], check=True)
        subprocess.run([java_tool("java"), "-cp", os.pathsep.join([str(classes), str(jar)]),
                        "cn.huinengkj.monitor.DeviceTagTest"], check=True)
        subprocess.run([java_tool("java"), "-cp", os.pathsep.join([str(classes), str(jar)]),
                        "cn.huinengkj.monitor.AlarmDeltaTest"], check=True)
        subprocess.run([java_tool("java"), "-cp", os.pathsep.join([str(classes), str(jar)]),
                        "cn.huinengkj.monitor.NotificationDataTest"], check=True)
        database = work / "customer.sqlite3"
        with HuinengServer(0, database, dist=work / "web", instance_id="test-room") as server:
            thread = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.02})
            thread.start()
            try:
                # Only the fixture owner may enroll the fresh station. The app cannot call setup.
                client = HTTPConnection(HOST, server.server_port, timeout=5)
                try:
                    client.request("GET", "/api/session")
                    if not json.loads(client.getresponse().read())["canSetup"]:
                        raise AssertionError("Expected a fresh unclaimed customer station.")
                finally:
                    client.close()
                credentials = {"username": "test-" + secrets.token_hex(5), "password": secrets.token_urlsafe(28)}
                token, account, _ = server.accounts.setup(dict(credentials, name="临时验收"))
                recipient = {"username": "shift-" + secrets.token_hex(5), "password": secrets.token_urlsafe(28)}
                server.accounts.save_account(dict(recipient, name="临时接班", groupId="operator"),
                                             create=True, actor=account)
                from metering import REGISTER
                server.metering.append(REGISTER, dict(siteId="@current-station", revision=0, medium="electricity",
                    name="总表", serial="T001", multiplier=1000, dailyLimit=10000000), account, False)
                server.device_care.save("in1", dict(revision=0, kind="service", title="维保",
                    basis="hours", due="2026-12-31", current=30, limit=100), account["username"])
                server.accounts.logout(token, account)
                # The temporary station owns this alarm. No external gateway or installed project is involved.
                with server.store.write() as db:
                    alarm_id = db.execute(
                        "INSERT INTO simulation_alarm(point_id,device,message,level,start) VALUES (NULL,?,?,2,1)",
                        ("配电房", "通信异常"),
                    ).lastrowid
                # Desktop HttpURLConnection suppresses Origin unless explicitly enabled.
                command = [java_tool("java"), "-Dsun.net.http.allowRestrictedHeaders=true", "-cp",
                           os.pathsep.join([str(classes), str(jar)]),
                           "cn.huinengkj.monitor.StationHistoryTest", "--session"]
                if live:
                    command.append("--live")
                payload = json.dumps({"credentials": credentials, "port": server.server_port,
                                      "recipient": recipient, "newPassword": secrets.token_urlsafe(28),
                                      "alarmId": f"simulation-{alarm_id}"})
                subprocess.run(command, input=payload.encode(), timeout=75, check=True)
                with closing(sqlite3.connect(database)) as db:
                    if db.execute("SELECT COUNT(*) FROM customer_session").fetchone()[0]:
                        raise AssertionError("Server retained an active session after logout.")
                    orders = db.execute(
                        "SELECT alarm_id,inspection_record_id,status,revision FROM ops_work_order ORDER BY id"
                    ).fetchall()
                    if orders != [(None, None, "completed", 6), (alarm_id, None, "pending", 1),
                                  (None, 2, "pending", 1)]:
                        raise AssertionError("Unexpected order writes or revision count.")
                    plans = db.execute("SELECT revision,active,interval_days FROM ops_inspection_plan").fetchall()
                    records = db.execute("SELECT plan_id,result FROM ops_inspection_record ORDER BY id").fetchall()
                    if plans != [(6, 1, 2)] or records != [(1, "normal"), (1, "abnormal")]:
                        raise AssertionError("Unexpected inspection writes or revision count.")
                    photos = db.execute("SELECT record, stage, author FROM ops_field_photo ORDER BY id").fetchall()
                    if photos != [("WO-000002", "维修前", credentials["username"]),
                                  ("IR-000002", "巡检", credentials["username"])]:
                        raise AssertionError("Field photos were duplicated or attached to the wrong record.")
                    shifts = db.execute("SELECT author, recipient, receipt FROM ops_handover "
                                        "WHERE accepted IS NOT NULL").fetchall()
                    if (shifts != [(credentials["username"], recipient["username"], "已核对未结工单")]
                            or db.execute("SELECT COUNT(*) FROM ops_handover").fetchone()[0] != 1):
                        raise AssertionError("Unexpected shift owner, recipient or receipt.")
            finally:
                server.shutdown()
                thread.join()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--live", action="store_true")
    check(parser.parse_args().live)
