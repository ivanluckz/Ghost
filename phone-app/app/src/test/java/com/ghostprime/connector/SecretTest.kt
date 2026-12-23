package com.ghostprime.connector

import android.text.InputType
import android.text.method.PasswordTransformationMethod
import android.widget.EditText
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** Which questions of the AI are answered in dots, and which in plain sight. */
@RunWith(AndroidJUnit4::class)
class SecretTest {
    @get:Rule val phone = Phone()

    private fun all(secret: Boolean, vararg questions: String) = assertEquals("wrong", emptyList<String>(), questions.filter { asksSecret(it) != secret })

    @Test fun dots() = all(true,
        "What is your password?", "What's the Wi-Fi password?", "Enter your passcode.", "What's your PIN?", "What is your MoMo pin?", "What is your mPIN?", "What's your pincode?", "What is the PIN code of your SIM card?", "And the PUK?",
        "Amazon wants the 6-digit code it just texted you. What is it?", "What's the verification code?", "Google sent a code to your phone. What does it say?", "Please write the code you got by SMS.",
        "The code?", "What is the door code?", "What's the code to get into the building?", "What is the code to unlock the bike?", "What's the Wi-Fi code?", "What's your postcode, and your PIN?",
        "What is the CVV on the back of your card?", "Which OTP did they text you?", "What's your API key?", "What is your recovery phrase?",
        "Quel est votre mot de passe ?", "Quel est le code PIN de la carte ?", "Quel code avez-vous reçu par SMS ?", "Quel est le code à 6 chiffres ?", "Quel est le code de la porte ?",
        "Quel est votre code secret ?", "Quel est le code de votre carte ?", "Quelle est la clé du Wi-Fi ?",
        "Wie lautet dein Passwort?", "Wie heißt das WLAN-Kennwort?", "Was ist das Gerätepasswort?", "Wie ist die PIN?", "Welchen Code hast du per SMS bekommen?",
        "Wie lautet der Bestätigungscode?", "Wie lautet der 6-stellige Code?", "Wie lautet der Code für die Haustür?", "Welche TAN zeigt die App?", "Wie lautet die Geheimzahl?",
        "Nenosiri lako ni nini?", "Neno la siri la Wi-Fi ni lipi?", "Neno lako la siri ni lipi?", "Namba yako ya siri ya M-Pesa ni ipi?", "Msimbo uliotumwa kwa SMS ni upi?",
        "Msimbo wa uthibitishaji ni upi?", "Kodi ya siri ni ipi?",
        "Ijambo banga ryawe ni irihe?", "Ijambobanga rya Wi-Fi ni irihe?", "Ijambo ry'ibanga ryawe ni irihe?", "Ijambo ryibanga ryawe ni irihe?", "Umubare w'ibanga wa MoMo ni uwuhe?",
        "Umubare wawe w’ibanga ni uwuhe?", "Kode bakwoherereje ni iyihe?", "Kode yo kwemeza ni iyihe?")

    @Test fun inPlainSight() = all(false,
        "What should I put on the shopping list?", "Which shipping address?", "Which topping would you like?", "Is that a typing mistake?", "What is your opinion of it?", "Which spinning class?",
        "What's the postcode?", "What is your postal code?", "Which zip code should it be sent to?", "What is the country code of the number I got?", "Which promo code should I use?",
        "What should the QR code open?", "What did you mean by the error code they sent you?", "What is the code of the course?", "Which USSD code should I dial?",
        "What is the MoMo code of the shop?", "What's the merchant's code?", "Which key should the song be in?", "How many passengers?",
        "Quel est votre code postal ?", "À quelle adresse l'envoyer ?", "Quel code promo ?", "Quel est le code marchand ?", "Quelle épingle ?",
        "Wie lautet die Postleitzahl?", "Welchen Rabattcode hast du bekommen?", "Welche Spinne ist das?", "An welche Adresse?", "Welche Tante?",
        "Msimbo wako wa posta ni upi?", "Msimbo wa duka ni upi?", "Nitume kwa nani?", "Neno gani?", "Namba ya simu ya Aline ni ipi?", "Kodi ni kiasi gani?",
        "Kode yawe y'iposita ni iyihe?", "Kode ya MoMo y'umucuruzi ni iyihe?", "Nohereze kuri nde?", "Ni irihe jambo?", "Umubare wa telefoni wa Aline ni uwuhe?")

    /** The AI only types these and gets a word in their place. A PIN or a code it gets as it is. */
    @Test fun wholePasswords() {
        for (q in listOf("What is your password?", "Enter the passphrase.", "Quel est votre mot de passe ?", "Wie heißt das WLAN-Kennwort?", "Wie lautet dein Passwort?",
            "Nenosiri lako ni nini?", "Neno la siri la Wi-Fi ni lipi?", "Ijambo banga ryawe ni irihe?", "Ijambo ry'ibanga ryawe ni irihe?")) assertEquals(q, true to true, asksPassword(q) to asksSecret(q))
        for (q in listOf("What's your PIN?", "The code?", "Wie lautet die Geheimzahl?", "Namba yako ya siri ya M-Pesa ni ipi?", "Umubare w'ibanga wa MoMo ni uwuhe?")) assertEquals(q, false to true, asksPassword(q) to asksSecret(q))
        assertEquals(false, asksPassword("Which word should I look up?"))
    }

    /** The app's card and the ghost's go by the same. */
    @Test fun onBothCards() {
        val ai = SlowAi()
        phone.accessibility(); phone.ai(ai); phone.open()
        phone.leave() // so that the ghost is out and shows the question too
        Engine.submit("Log me in at the library and order the book")
        fun hidden(f: EditText) = (f.transformationMethod is PasswordTransformationMethod) to (f.inputType and InputType.TYPE_MASK_VARIATION == InputType.TYPE_TEXT_VARIATION_PASSWORD)
        for ((question, dots) in listOf("Quel est votre mot de passe ?" to true, "Which shipping address?" to false)) {
            ai.turns += Turn("", listOf(use("ask_user", "question" to question)))
            phone.until(question) { Engine.question?.text == question }
            phone.rest()
            val app = phone.activity.window.decorView.all().filterIsInstance<EditText>().first { it.hint == "Your answer" }
            assertEquals("in the app: $question", dots to dots, hidden(app))
            assertEquals("on the ghost's card: $question", dots to dots, hidden(phone.card!!.all().filterIsInstance<EditText>().first()))
            Engine.resolve(Engine.question!!, "x"); phone.rest()
        }
        ai.turns += Turn("Done.", emptyList())
        phone.until("the end") { !Engine.running }
    }
}
