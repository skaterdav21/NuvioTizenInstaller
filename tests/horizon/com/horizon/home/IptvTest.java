package com.horizon.home;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.*;

/** Horizon's IPTV playlist and guide reader, off the TV. Run by CI after the Horizon patches are applied. */
public class IptvTest {
    static int n;
    static void eq(Object want, Object got, String what) { n++; if (!Objects.equals(want, got)) throw new AssertionError(what + ": wanted " + want + ", got " + got); }
    static Iptv.Playlist m3u(String url, String... l) throws Exception { return Iptv.parseM3u(new BufferedReader(new StringReader(String.join("\r\n", l))), url); }
    static InputStream in(String s) { return new ByteArrayInputStream(s.getBytes(StandardCharsets.UTF_8)); }

    public static void main(String[] a) throws Exception {
        Iptv.Playlist p = m3u("http://tv.test:8080/get.php?username=da%40ve&password=p1&type=m3u_plus",
                "\uFEFF#EXTM3U",
                "#EXTINF:-1 tvg-id=\"ESPN.us\" tvg-name=\"x\" tvg-logo=\"http://l/e.png\" group-title=\"US, Sports\",US: ESPN HD",
                "http://tv.test:8080/da@ve/p1/101.ts",
                "#EXTINF:-1 group-title=\"News\",CNN, International", "#EXTVLCOPT:http-user-agent=Foo", "http://cdn.test/cnn.m3u8|Referer=http%3A%2F%2Fr.test",
                "#EXTINF:-1 group-title=\"Movies\",A Film", "http://tv.test:8080/movie/da@ve/p1/5.mkv",
                "#EXTINF:-1 tvg-id=\"\",Local 9", "#EXTGRP:Locals", "http://tv.test:8080/da@ve/p1/102",
                "#EXTINF:-1,Local 9", "http://other.test/9");
        eq(4, p.channels.size(), "films left out");
        Iptv.Channel espn = p.channels.get(0), cnn = p.channels.get(1), nine = p.channels.get(2);
        eq("US: ESPN HD", espn.name, "name after a quoted comma"); eq("US, Sports", espn.group, "group");
        eq("http://tv.test:8080/live/da@ve/p1/101.m3u8", espn.streams.get(0).url, "HLS first"); eq("http://tv.test:8080/da@ve/p1/101.ts", espn.streams.get(1).url, "original as the fallback");
        eq("CNN, International", cnn.name, "comma in a name"); eq("http://cdn.test/cnn.m3u8", cnn.streams.get(0).url, "options cut off the link");
        eq("Foo", cnn.streams.get(0).agent, "user agent"); eq("http://r.test", cnn.streams.get(0).referer, "referer"); eq(1, cnn.streams.size(), "one link");
        eq("Locals", nine.group, "EXTGRP"); eq("Other", p.channels.get(3).group, "no group");
        eq(false, nine.id.equals(p.channels.get(3).id), "unique ids");
        eq("http://tv.test:8080/xmltv.php?username=da%40ve&password=p1", p.epgUrl, "Xtream guide");
        eq("http://g.test/a.xml.gz", m3u("http://x.test/l.m3u", "#EXTM3U url-tvg=\"http://g.test/a.xml.gz,http://g.test/b.xml\"").epgUrl, "guide from the playlist");
        eq(null, m3u("http://x.test/l.m3u", "#EXTM3U").epgUrl, "no guide");

        eq(1797654600L, Iptv.time("20261218203000 -0800") , "offset");
        eq(java.time.Instant.parse("2026-12-19T04:30:00Z").getEpochSecond(), Iptv.time("20261219043000"), "UTC");
        eq(java.time.Instant.parse("2028-02-29T00:00:00Z").getEpochSecond(), Iptv.time("202802290530 +0530"), "leap day, no seconds");
        eq(0L, Iptv.time("soon"), "nonsense");

        long t = Iptv.time("20261219040000 +0000");
        String xml = "<?xml version=\"1.0\"?><!DOCTYPE tv SYSTEM \"xmltv.dtd\"><tv><channel id=\"espn.US\"><display-name>ESPN</display-name></channel>"
                + "<channel id=\"cnnint\"><display-name>CNN International</display-name></channel><channel id=\"zz\"><display-name>Other</display-name></channel>"
                + "<programme start=\"20261219050000 +0000\" stop=\"20261219060000 +0000\" channel=\"espn.US\"><title>Second</title></programme>"
                + "<programme start=\"20261219030000 +0000\" stop=\"20261219050000 +0000\" channel=\"espn.US\"><title>Lakers &amp; Suns</title><desc>Live</desc><category>Sports</category></programme>"
                + "<programme start=\"20261219043000 +0000\" stop=\"20261219053000 +0000\" channel=\"espn.US\"><title>Overlap</title></programme>"
                + "<programme start=\"20261210030000 +0000\" stop=\"20261210050000 +0000\" channel=\"espn.US\"><title>Old</title></programme>"
                + "<programme start=\"20261219040000 +0000\" stop=\"20261219050000 +0000\" channel=\"cnnint\"><title>News</title></programme>"
                + "<programme start=\"20261219040000 +0000\" stop=\"20261219050000 +0000\" channel=\"zz\"><title>No</title></programme></tv>";
        eq(2, Iptv.fillGuide(in(xml), p.channels, t - 3600, t + 36 * 3600), "channels with a guide");
        eq(2, espn.progs.size(), "in the window, no overlap"); eq("Lakers & Suns", espn.progs.get(0).t, "sorted, entities"); eq("Sports", espn.progs.get(0).cat, "category");
        eq("News", cnn.progs.get(0).t, "matched by name");
        boolean broke = false;
        try { Iptv.fillGuide(in(xml.substring(0, xml.indexOf("channel=\"zz\"><title>"))), p.channels, t - 3600, t + 36 * 3600); } catch (Exception e) { broke = true; }
        eq(true, broke, "cut-off guide reported"); eq(2, espn.progs.size(), "but what came first is kept");

        // Real download: gzip, http redirect, and a big playlist and guide.
        com.sun.net.httpserver.HttpServer s = com.sun.net.httpserver.HttpServer.create(new java.net.InetSocketAddress("127.0.0.1", 0), 0);
        ByteArrayOutputStream z = new ByteArrayOutputStream();
        try (Writer w = new OutputStreamWriter(new java.util.zip.GZIPOutputStream(z), StandardCharsets.UTF_8)) {
            w.write("<tv>");
            for (int c = 0; c < 8000; c++) for (int h = 0; h < 72; h++) w.write("<programme start=\"" + (h < 24 ? "20261219" : h < 48 ? "20261220" : "20261221") + String.format("%02d", h % 24) + "0000 +0000\" stop=\"" + (h < 23 ? "20261219" : h < 47 ? "20261220" : "20261221") + String.format("%02d", h % 24 == 23 ? 23 : h % 24 + 1) + (h % 24 == 23 ? "5900" : "0000") + " +0000\" channel=\"c" + c + "\"><title>Show " + h + "</title><desc>" + "words ".repeat(40) + "</desc></programme>\n");
            w.write("</tv>");
        }
        final byte[] gz = z.toByteArray();
        s.createContext("/r", x -> { x.getResponseHeaders().add("Location", "/guide.xml.gz"); x.sendResponseHeaders(302, -1); x.close(); });
        s.createContext("/guide.xml.gz", x -> { x.sendResponseHeaders(200, gz.length); x.getResponseBody().write(gz); x.close(); });
        s.start();
        File f = File.createTempFile("epg", ".gz");
        Iptv.download("http://127.0.0.1:" + s.getAddress().getPort() + "/r", f);
        List<Iptv.Channel> big = new ArrayList<>();
        for (int c = 0; c < 4000; c++) { Iptv.Channel ch = new Iptv.Channel(); ch.tvgId = "C" + c; ch.name = "Chan " + c; big.add(ch); }
        long began = System.nanoTime();
        int got; try (InputStream i = Iptv.open(f)) { got = Iptv.fillGuide(i, big, t - 3600, t + 12 * 3600); }
        eq(4000, got, "big guide"); eq(13, big.get(0).progs.size(), "12 hour window");
        Runtime rt = Runtime.getRuntime(); System.gc();
        System.out.printf("576,000 programmes read in %.1fs, %d MB held%n", (System.nanoTime() - began) / 1e9, (rt.totalMemory() - rt.freeMemory()) >> 20);
        try { Iptv.download("http://127.0.0.1:" + s.getAddress().getPort() + "/none", f); eq(1, 2, "404 must fail"); } catch (Exception e) { eq("HTTP 404", e.getMessage(), "404"); }
        eq(true, f.length() > 0, "old copy kept after a failed download");
        s.stop(0);
        System.out.println("Horizon IPTV: " + n + " checks passed");
    }
}
