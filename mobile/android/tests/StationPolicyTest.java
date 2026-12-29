package cn.huinengkj.monitor;

/** Pure JDK. Compile alongside StationPolicy.java and run cn.huinengkj.monitor.StationPolicyTest. */
public final class StationPolicyTest {
    private static void expect(boolean expected, String method, String path) {
        if (StationPolicy.allowed(method, path) != expected) throw new AssertionError(method + " " + path);
    }

    public static void main(String[] args) {
        String demo = StationPolicy.origin("https://DEMO.huinengkj.com.:443/", false);
        if (!"https://demo.huinengkj.com".equals(demo)
                || !StationPolicy.credentialsAllowed(demo, StationPolicy.LOGIN, "演示账号")
                || StationPolicy.credentialsAllowed(demo, StationPolicy.LOGIN, "operator")
                || StationPolicy.credentialsAllowed(demo, StationPolicy.LOGIN, null)
                || StationPolicy.credentialsAllowed(demo, StationPolicy.PASSWORD, null)
                || !StationPolicy.credentialsAllowed("https://station.example.com", StationPolicy.LOGIN, "operator"))
            throw new AssertionError("Demo credentials must be isolated from other stations");
        try {
            StationPolicy.origin(demo + ":8443", true);
            throw new AssertionError("Unexpected demo port");
        } catch (IllegalArgumentException expected) { }
        String base = "/api/history?point=";
        expect(true, "GET", base+"in1.p&hours=1&end=1790000000000");
        expect(true, "GET", base+"in1.p&hours=168&resolution=5m");
        expect(false, "GET", base+"in1.p&hours=168&end=1790000000000");
        expect(false, "GET", base+"in1.p&hours=1&end=0&extra=4");
        expect(true, "GET", "/api/workorders/photos?id=WO-01&photo=PH-05");
        expect(false, "GET", "/api/inspection-records/photos?id=WO-01");
        expect(false, "POST", "/api/workorders/photos?id=WO-01");
        expect(true, "POST", "/api/handovers");
        expect(false, "GET", "/api/field-events?cursor=");
        for (String method : new String[]{"GET", "POST"}) {
            expect(true, method, "/api/session/devices");
            expect(false, method, "/api/session/devices/");
            expect(false, method, "/api/session/devices?id=1");
        }
        expect(false, "DELETE", "/api/session/devices");
        for (String api : new String[]{StationPolicy.CAMERAS, StationPolicy.VISION, StationPolicy.FIRE}) {
            expect(true, "GET", api);
            expect(false, "POST", api);
            for (String tail : new String[]{"?", "?siteId=other", "/settings", "?at=1", "?camera=../rack",
                    "?camera=a&at=0", "?camera=a&at=1&at=2", "?point=one&minutes=2", "?camera=one&point=one",
                    "?point=one&point=two", "?camera=%20", "?camera=" + "a".repeat(49), "?camera=a#fragment"})
                expect(false, "GET", api + tail);
            boolean video = !api.equals(StationPolicy.FIRE);
            expect(video, "GET", api + "?camera=rack-01");
            expect(video, "GET", api + "?camera=rack-01&at=1790000000000");
            expect(!video, "GET", api + "?point=pump.pressure&minutes=360");
            expect(false, "POST", api + "?camera=aisle");
        }
        expect(false, "GET", "/patrol/aisle.mp4");
        expect(false, "POST", "/internal/watch-feed");
        expect(true, "GET", StationPolicy.EDGE_COLLECTION);
        for (String uri : new String[]{StationPolicy.FEEDERS+"1", StationPolicy.FEEDERS+"7",
                StationPolicy.CIRCUIT+"hv-pt&days=7", StationPolicy.CIRCUIT+"out4&days=1"}) {
            expect(true,"GET",uri);
            expect(false,"POST",uri);
            expect(false,"GET",uri+"&days=1");
            expect(false,"GET",uri+"&siteId=x");
        }
        for (String q : new String[]{"in1", "out0&days=7", "in1&days=2", "in1&device=out1&days=1"})
            expect(false,"GET",StationPolicy.CIRCUIT+q);
        for (String uri : new String[]{StationPolicy.SPARES, StationPolicy.TARIFFS,
                StationPolicy.BILL_YEAR+"in1.p&year=2000", StationPolicy.BILL_YEAR+"out12.p&year=2099"}) {
            expect(true,"GET",uri);
            for (String method : new String[]{"POST","PUT","DELETE","PATCH"}) expect(false,method,uri);
            for (String extra : new String[]{"?", "&siteId=x", "&year=2026", "#", "/other"}) expect(false,"GET",uri+extra);
        }
        for (String q : new String[]{"in1.p", "out1.p&year=2100", "in1.p&year=99", "in1.ia&year=2026",
                "pv1.p&year=2026", "in1.p&point=out2.p&year=2026"}) expect(false,"GET",StationPolicy.BILL_YEAR+q);
        for (String method : new String[]{"POST", "PATCH", "DELETE", "PUT", "HEAD"})
            expect(false, method, StationPolicy.EDGE_COLLECTION);
        for (String suffix : new String[]{"?", "?action=status", "/pause", "?gatewayId=other", "#x", "/"})
            expect(false, "GET", StationPolicy.EDGE_COLLECTION + suffix);
        String longest = new String(new char[62]).replace('\0', 'x') + ".p";
        for (String suffix : new String[]{"", "?date=2026-01-01"}) {
            expect(true, "GET", StationPolicy.QUALITY + suffix);
            expect(false, "POST", StationPolicy.QUALITY + suffix);
        }
        for (String suffix : new String[]{"?date=2026-13-01", "?date=2026-12-32", "?date=2026-1-1",
                "?date=2026-12-01&date=2026-12-02", "?gatewayId=any", "?point=in1.p", "/extra"}) {
            expect(false, "GET", StationPolicy.QUALITY + suffix);
        }
        for (String suffix : new String[]{"1", "7", "30", "90", "365", "1&hour=0", "1&hour=23",
                "1&date=2026-01-01&hour=9", "365&date=2026-12-27"}) {
            String query = StationPolicy.STATISTICS + longest + "&days=" + suffix;
            expect(true, "GET", query);
            expect(false, "POST", query);
        }
        for (String suffix : new String[]{"0", "3", "01", "366", "1&hour=01", "1&hour=24", "7&hour=1",
                "30&date=2026-01-01&hour=0", "1&point=x.y", "1&days=7", "1&date=2026-02-12&site=x"}) {
            expect(false, "GET", StationPolicy.STATISTICS + "in1.p&days=" + suffix);
        }
        for (String point : new String[]{"in1.p", "hv-spare.thdu", "pv2.irr", "ess1.soc", "M_4.u_A", longest}) {
            for (int hours : new int[]{1, 6, 24, 168}) {
                String path = base + point + "&hours=" + hours;
                expect(true, "GET", path);
                for (String method : new String[]{"POST", "PUT", "DELETE", "HEAD", "get"}) {
                    expect(false, method, path);
                }
            }
        }
        for (String point : new String[]{"", ".p", "in1.", "in1..p", "a.b.c", longest + "a", "in1%2Ep",
                "in1/p", "in1.p%26end%3D1", "in1.p&point=pv1.p", "../in1.p", "in1.p\n", "in1.p?"}) {
            expect(false, "GET", base + point + "&hours=1");
            expect(false, "GET", StationPolicy.STATISTICS + point + "&days=1");
        }
        for (String suffix : new String[]{"", "0", "01", "1.0", "-1", "167", "168.0", "168&recent=1", "6&hours=24",
                "1&recent=1", "24&", "1#fragment", "6\n", "1%00", "24/extra"}) {
            expect(false, "GET", base + "in1.p&hours=" + suffix);
        }
        for (String path : new String[]{"/api/history", "/api/history?hours=1&point=in1.p",
                "/api/history/?point=in1.p&hours=1", "/api/history?point=in1.p", "/api/telemetry?x=1",
                "/api/alarm?id=simulation-1&extra=1", "/api/session/setup", "/api/session/exchange", "/api/control"}) {
            expect(false, "GET", path);
            expect(false, "POST", path);
        }
        for (String path : new String[]{"/api/session", "/api/telemetry", "/api/alarms"}) {
            expect(true, "GET", path);
            expect(false, "POST", path);
        }
        for (String write : new String[]{"/api/alarms/acknowledge", "/api/alarms/notes"}) {
            expect(false, "GET", write);
            expect(true, "POST", write);
            expect(false, "POST", write + "/");
        }
        for (String endpoint : new String[]{"/api/alarm?id=", "/api/alarm-capture?id="}) {
            expect(true, "GET", endpoint + "simulation-42");
            expect(false, "POST", endpoint + "simulation-42");
            for (String suffix : new String[]{"", "-1", "1&", "1&id=simulation-2", "../", "1234567891234567"}) {
                expect(false, "GET", endpoint + "simulation-" + suffix);
            }
        }
        for (String query : new String[]{"1", "7", "30", "30&before=simulation-2"}) {
            expect(true, "GET", StationPolicy.CAPTURES + query);
            expect(false, "POST", StationPolicy.CAPTURES + query);
        }
        for (String query : new String[]{"", "90", "7&days=1", "30&before=simulation-0", "1&limit=40"})
            expect(false, "GET", StationPolicy.CAPTURES + query);
        expect(false, "GET", StationPolicy.CAPTURE + "simulation-01");
        String calculated = "calc-" + "f".repeat(32);
        expect(false, "GET", StationPolicy.ASSETS+"?id=outside");
        expect(false, "PUT", StationPolicy.ASSETS);
        for (String key : new String[]{"in1", "hv-1", "A_021", "z".repeat(64)}) {
            expect(true, "GET", StationPolicy.DEVICE_CARE + key);
            expect(true, "POST", StationPolicy.DEVICE_CARE + key);
            expect(false, "PUT", StationPolicy.DEVICE_CARE + key);
        }
        for (String key : new String[]{"", "in1&file=1", "in1&device=out2", "in1.p", "%2Fin1", "a".repeat(65)})
        {
            expect(false, "GET", StationPolicy.DEVICE_CARE + key);
            expect(false, "POST", StationPolicy.DEVICE_CARE + key);
        }
        for (String path : new String[]{StationPolicy.FLEET, StationPolicy.PROJECTS, StationPolicy.METER_BOOK}) {
            expect(true,"GET",path);
            expect(false,"GET",path+"?siteId=other");
            expect(false,"POST",path);
        }
        expect(true,"POST",StationPolicy.METER_ENTRY);
        expect(false,"GET",StationPolicy.METER_ENTRY);
        expect(false,"POST",StationPolicy.METER_BOOK+"/meters");
        expect(false,"POST",StationPolicy.METER_BOOK+"/bills");
        for (String path : new String[]{StationPolicy.ASSETS, StationPolicy.CALCULATED, StationPolicy.CALCULATED_DETAIL + calculated}) {
            expect(true, "GET", path);
            expect(false, "POST", path);
        }
        for (String bad : new String[]{"", calculated + "0", calculated + "&id=" + calculated,
                calculated.toUpperCase(), "in1.p", "calc-" + "0".repeat(31), calculated + "#edit"})
            expect(false, "GET", StationPolicy.CALCULATED_DETAIL + bad);
        expect(true, "GET", StationPolicy.ORDERS);
        for (String path : new String[]{StationPolicy.ORDERS, StationPolicy.ASSIGNMENT,
                StationPolicy.STATUS, StationPolicy.ORDER_NOTE, StationPolicy.ORDER_COSTS}) {
            expect(true, "POST", path);
            if (!path.equals(StationPolicy.ORDERS)) expect(false, "GET", path);
            for (String method : new String[]{"PUT", "DELETE", "PATCH", "HEAD", "post"}) expect(false, method, path);
            for (String suffix : new String[]{"/", "?id=", "/../", "#draft", "?siteId=other"}) {
                expect(false, "POST", path + suffix);
                expect(false, "GET", path + suffix);
            }
        }
        for (String id : new String[]{"WO-1", "WO-000012", "WO-123456789012345"}) {
            expect(true, "GET", StationPolicy.ORDER_DETAIL + id);
            expect(true, "GET", StationPolicy.COST_DETAIL + id);
            expect(false, "POST", StationPolicy.COST_DETAIL + id);
            expect(false, "POST", StationPolicy.ORDER_DETAIL + id);
        }
        for (String id : new String[]{"WO-", "wo-1", "WO--1", "WO-12.4", "WO-1234567890123456", "WO-%31",
                "WO-1&id=WO-2", "WO-1\n", "WO-1/extra", "simulation-1", "1"}) {
            expect(false, "GET", StationPolicy.ORDER_DETAIL + id);
            expect(false, "GET", StationPolicy.COST_DETAIL + id);
        }
        for (String path : new String[]{"/api/inspections", "/api/inspection-records"}) {
            String prefix = path.endsWith("records") ? "IR-" : "IP-";
            expect(true, "GET", path);
            expect("IP-".equals(prefix), "POST", path);
            for (String id : new String[]{"1", "000123", "123456789012345"}) {
                expect(true, "GET", path + "?id=" + prefix + id);
                expect(false, "POST", path + "?id=" + prefix + id);
            }
            for (String suffix : new String[]{"", "-1", "0.5", "%31", "1234567890123456", "1/extra",
                    "1&id=IP-2", "1#fragment", "2\n", "3&siteId=other"}) {
                expect(false, "GET", path + "?id=" + prefix + suffix);
            }
        }
        expect(false, "GET", "/api/inspections?id=IR-1");
        expect(false, "GET", "/api/inspection-records?id=IP-1");
        for (String path : new String[]{"/api/inspections/status", "/api/inspections/execute"}) {
            expect(true, "POST", path);
            expect(false, "GET", path);
            expect(false, "POST", path + "/");
            expect(false, "POST", path + "?id=IP-1");
        }
        for (String hours : new String[]{"24", "168"}) {
            expect(true, "GET", "/api/energy-history?hours=" + hours);
            expect(false, "POST", "/api/energy-history?hours=" + hours);
        }
        for (String path : new String[]{"/api/energy-history", "/api/inspection-records/status",
                "/api/inspections/status/..", "/api/inspections/delete", "/api/inspection-records/",
                "/api/energy-history?hours=24#fragment", "/api/energy-history?hours=24&hours=168",
                "/api/energy-history?hours=168&end=0", "/api/energy-history?hours=1", "/api/energy-history?hours=024"}) {
            expect(false, "GET", path);
            expect(false, "POST", path);
        }
        expect(true, "GET", StationPolicy.CONTROL);
        expect(true, "POST", StationPolicy.CONTROL);
        expect(true, "POST", StationPolicy.SECURITY);
        expect(false, "GET", StationPolicy.SECURITY);
        expect(false, "POST", StationPolicy.CONTROL + "?point=out1.s");
        for (String part : new String[]{"login", "logout", "password"}) {
            expect(true, "POST", "/api/session/" + part);
            expect(false, "GET", "/api/session/" + part);
        }
        System.out.println("History, energy, work order and inspection path and method checks passed.");
    }
}
