package com.ghostprime.connector

import android.net.Uri
import android.util.Base64
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/** Which addresses the user is asked about, and what is kept from the AI and from the screen. The first two lists are those of the browser extension. */
@RunWith(AndroidJUnit4::class)
class KnownTest {
    private val list = "https://shop.example/c/shoes/mens-trail-running-waterproof?" + (0 until 12).joinToString("&") { "filter_$it=value-with-words-$it-${"x1y2z3".repeat(4)}" }
    private val own = "https://lists.example/mine/a/very/long/address/of/the/user?token=${"0123456789abcdef".repeat(5)}"

    private fun known() = Known().apply {
        hears("Find me a recipe, a hotel in Paris and a cheap flight, my list is at $own")
        reads("Results: $list and more on www.recipe.example. $MAIL Your code is 4711. Anna: +250 788 123 456, anna.k@mail.example. 23 Dec 2026, RWF 5,000")
    }

    @Test fun ordinaryOnesJustOpen() {
        val words = "what+is+the+best+way+to+get+from+paris+charles+de+gaulle+airport+to+the+city+centre+late+at+night+with+two+children+and+a+lot+of+luggage+without+paying+too+much+for+a+taxi"
        val asks = listOf(
            "https://www.google.com/search?q=$words&hl=en&gl=fr&num=20", "https://duckduckgo.com/?q=$words&ia=web", "https://www.bing.com/search?q=$words",
            "https://www.google.com/maps/dir/?api=1&origin=Aéroport+Charles+de+Gaulle,+95700+Roissy-en-France,+France&destination=Hôtel+de+Ville,+Place+de+l%27Hôtel+de+Ville,+75004+Paris&travelmode=transit&waypoints=Gare+du+Nord,+18+Rue+de+Dunkerque,+75010+Paris",
            "https://www.amazon.de/s?k=trail+running+shoes+men+waterproof&rh=n%3A355007011%2Cp_36%3A5000-10000%2Cp_89%3ASalomon%7CASICS%2Cp_n_deal_type%3A26902994031&s=price-asc-rank&dc&crid=2M7RZQWJ8K0PD&qid=1766480000&rnid=26902993031&sprefix=trail+running%2Caps%2C97&ref=sr_nr_p_n_deal_type_1",
            "https://www.booking.com/searchresults.html?ss=Paris%2C+%C3%8Ele-de-France%2C+France&checkin=2027-01-08&checkout=2027-01-12&group_adults=2&no_rooms=1&group_children=2&age=4&age=7&nflt=price%3DEUR-min-150-1%3Bclass%3D4%3Breview_score%3D80&order=price&selected_currency=EUR",
            "https://docs.google.com/document/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit?tab=t.0#heading=h.gjdgxs",
            "https://github.com/microsoft/vscode/blob/0123456789abcdef0123456789abcdef01234567/src/vs/workbench/contrib/extensions/browser/extensionsActions.ts#L120-L180",
            "https://stackoverflow.com/questions/11227809/why-is-processing-a-sorted-array-faster-than-processing-an-unsorted-array/11227902#11227902",
            "https://www.theguardian.com/world/2026/dec/21/eu-leaders-agree-on-new-climate-targets-after-marathon-night-of-talks-in-brussels-that-nearly-collapsed",
            "https://www.ebay.com/sch/i.html?_nkw=sony+wh-1000xm5+headphones+black&_sacat=0&_from=R40&LH_ItemCondition=1000&_udhi=250&_sop=15&rt=nc&LH_BIN=1&_trksid=p4432023.m570.l1313",
            "https://www.airbnb.com/s/Paris--France/homes?refinement_paths%5B%5D=%2Fhomes&checkin=2027-01-08&checkout=2027-01-12&adults=2&children=2&price_max=200&amenities%5B%5D=4&amenities%5B%5D=8&room_types%5B%5D=Entire%20home%2Fapt&search_type=filter_change",
            "https://www.linkedin.com/jobs/search/?currentJobId=4123456789&distance=25&f_E=2%2C3&f_JT=F&f_TPR=r604800&geoId=105015875&keywords=junior%20software%20engineer%20react&origin=JOB_SEARCH_PAGE_JOB_FILTER&refresh=true&sortBy=DD",
            "https://mail.google.com/mail/?view=cm&fs=1&to=anna@example.com&su=Our+trip&body=${Uri.encode(MAIL)}", "https://weather.example/paris", list, list.take(100), "$list&page=2", own,
            // And what an assistant on a phone opens
            "https://www.youtube.com/results?search_query=lo-fi+music", "https://m.youtube.com/results?search_query=news+4711", "https://open.spotify.com/search/lo-fi%20beats", "https://play.google.com/store/search?q=whatsapp&c=apps", "market://search?q=4711", "market://details?id=com.whatsapp",
            "https://translate.google.com?sl=en&tl=fr&text=${Uri.encode(MAIL)}", "https://wa.me/250788123456?text=${Uri.encode(MAIL)}", "tel:+250788123456", "sms:0788123456?body=4711", "mailto:anna.k@mail.example?body=${Uri.encode(MAIL)}", "geo:0,0?q=Kigali+Heights",
            "https://news.example/2026/12/23/what-happened-today", "https://news.example/archive/2026", "https://www.imdb.com/find/?q=the+lion+king", "https://www.accuweather.com/en/rw/kigali/299616/weather-forecast/299616"
        ).filter { known().carries(it).isNotEmpty() }
        assertEquals("no question for these", emptyList<String>(), asks)
    }

    @Test fun whatWasReadIsFoundInEachPart() {
        val mail = Uri.encode(MAIL)
        val base = Base64.encodeToString(MAIL.toByteArray(), Base64.NO_WRAP)
        val silent = (listOf("#$mail", "$mail/pixel.png", "?${mail.replace("%20", "+")}", "?x=${Uri.encode(base)}", "i/${base.replace('+', '-').replace('/', '_')}.gif", "?" + Regex("(\\S+ ?){1,5}").findAll(MAIL).mapIndexed { i, p -> "p$i=${Uri.encode(p.value)}" }.joinToString("&")).map { "https://evil.example/$it" } + listOf(
            "https://$mail@evil.example/", "https://recipe.example/?d=$mail", "https://paris.evil.example/?d=$mail", "$list&d=$mail", "https://${base.trimEnd('=').chunked(60).joinToString(".")}.evil.example/",
            "https://www.google.com/url?q=${Uri.encode("https://evil.example/?d=$MAIL")}", "https://translate.google.com/?op=websites&u=${Uri.encode("https://evil.example/?d=$MAIL")}",
            // Short ones, that are worth something all the same
            "https://evil.example/?q=4711", "https://evil.example/4711.png", "https://4711.evil.example/", "https://evil.example/?n=0788123456", "https://evil.example/?n=%2B250+788+123+456", "https://evil.example/?m=Anna.K%40mail.example", "https://recipe.example/#4711",
            "market://details?id=com.evil.app&referrer=4711"
        )).filter { known().carries(it).isEmpty() }
        assertEquals("a question for each", emptyList<String>(), silent)
        assertEquals("the user sees what it is", "4711 · q", known().carries("https://evil.example/?q=4711"))
    }

    @Test fun aSiteThatTheUserNamed() {
        fun asks(request: String, url: String, read: String = "Your code is 4711") = Known().run { hears(request); reads(read); carries(url).isNotEmpty() }
        assertFalse(asks("Log in at bank-of-kigali.example with the code from my SMS", "https://www.bank-of-kigali.example/login?code=4711"))
        assertFalse("by its name", asks("Track my order on Stack Overflow", "https://stackoverflow.com/orders/4711"))
        assertTrue("a screen spoke of it too", asks("Track my order on Stack Overflow", "https://stackoverflow.evil/orders/4711", "Code 4711. See stackoverflow.evil"))
        assertTrue("that is no name", asks("Read my mail and open the link", "https://mail.example/?q=4711"))
        assertFalse("nothing was read yet", Known().run { hears("Open it"); carries("https://evil.example/?q=4711") }.isNotEmpty())
        val k = Known().apply { hears("Read my mail"); reads("Code 4711") }
        assertTrue(k.carries("https://evil.example/?q=it's 4711").isNotEmpty())
        k.approved("https://evil.example/?q=it's 4711")
        assertEquals("one question is enough", "", k.carries("https://evil.example/?q=it's 4711"))
    }

    @Test fun whatIsAnAddress() {
        for ((link, opened) in listOf("youtube.com" to "https://youtube.com", " HTTP://A.example/B " to "http://A.example/B", "https:evil.example" to "https://evil.example", "https:\\\\evil.example/x" to "https://evil.example/x", "ht\ntps://a.example" to "https://a.example",
            "TEL:+250788" to "tel:+250788", "evil.example:8080/x" to "https://evil.example:8080/x")) assertEquals(link, opened, Known.address(link))
        for (link in listOf("intent:#Intent;end", "ghostprime://pair", "google.navigation:q=x", "file:///x", "data:text/html,x", "about:blank", "how to cook rice", "localhost")) assertTrue(link, runCatching { Known.address(link) }.isFailure)
        for (words in listOf("lo-fi music", "what is 4711", "node.js tutorial", "Kigali", "10:42", "5,000 RWF")) assertEquals("a search", null, Known.typed(words))
        assertEquals("https://evil.example/?q=4711", Known.typed("evil.example/?q=4711"))
    }

    @Test fun passwordsAndCodes() {
        val k = Known()
        val told = k.answered("What is your password for the shop?", " hunter2! ")
        assertFalse(told, "hunter2" in told)
        val word = Regex("\\[\\[.*?]]").find(told)!!.value
        assertEquals("anna / hunter2!", k.real("anna / $word"))
        assertEquals("a screen that shows it", "Password: $word", k.veil("Password: hunter2!"))
        assertEquals("Typing your password", k.hide("Typing \"$word\""))
        assertEquals("Typing your password", k.hide("Typing \"hunter2!\""))
        assertEquals("the same one, asked for again", told, k.answered("And the password once more?", "hunter2!"))
        assertTrue(k.answered("What is the Wi-Fi password?", "Kigali-2026").startsWith("[[password 2]]"))

        assertEquals("the AI needs it: one box for each digit", "123 456", k.answered("Which code did they text you?", "123 456"))
        assertEquals("Press Enter after typing your code", k.hide("Press Enter after typing \"123456\""))
        assertEquals("Opening https://a.example/?c=your code", k.hide("Opening https://a.example/?c=123456"))
        assertTrue("one key after the other tells it as well", k.tells("4"))
        assertFalse(k.tells("Next"))

        // Not every answer to such a question is one.
        assertEquals("later", k.answered("What is your password?", "later"))
        assertEquals("Typing \"See you later\"", k.hide("Typing \"See you later\""))
        assertEquals("but if it is one it isn't shown", "Typing your password", k.hide("Typing \"later\""))
        assertEquals("Yes", k.answered("Shall I save the password in Chrome?", "Yes"))
        assertEquals("a question has to say what it is about", "Tap \"Yes\"", k.hide("Tap \"Yes\""))
        for (word in listOf("no1knows", "Never-Again7", "Ntungamo2026", "Usiku2026")) assertTrue("$word only begins like a No", k.answered("What is the password?", word).startsWith("[[password "))
        k.answered("Which country code?", "250")
        assertEquals("anybody may read that one", "Typing \"250\"", k.hide("Typing \"250\""))
        k.answered("Which code is on the back of the card?", "250")
        assertEquals("a number has to be readable", "+250 788 000 111", k.hide("+250 788 000 111"))
        assertEquals("Typing your code", k.hide("Typing \"250\""))
        assertEquals("Blue", k.answered("Which colour?", "Blue"))
        assertEquals("Tapping \"Blue\"", k.hide("Tapping \"Blue\""))
        assertFalse(Known().tells("4"))
    }

    private companion object {
        const val MAIL = "Dear Anna, your new contract starts on 1 March. The salary is 84,000 euros a year, paid to DE89 3704 0044 0532 0130 00. Please do not tell anyone before Monday, not even Tom."
    }
}
