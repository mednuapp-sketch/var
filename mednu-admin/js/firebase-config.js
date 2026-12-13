// ============================================
//   MEDNU ADMIN — FIREBASE CONFIGURATION
//   Replace these values with your own Firebase
//   project credentials from Firebase Console
// ============================================

const firebaseConfig = {
  apiKey: "AIzaSyBh_sDZlUDbE-u-c_4-sWsT1gxvfTYqoco",
  authDomain: "mednu-healthcare-app.firebaseapp.com",
  projectId: "mednu-healthcare-app",
  storageBucket: "mednu-healthcare-app.firebasestorage.app",
  messagingSenderId: "1056867138858",
  appId: "1:1056867138858:web:2a2aa821fa4ab4f545b253"
};

// Initialize Firebase
firebase.initializeApp(firebaseConfig);

// App Check: proves requests come from this real admin site. The Cloud Functions the
// panel calls (settlements, coupons, refunds, totals ...) require a valid App Check
// token. This is a reCAPTCHA Enterprise site key (public by design, like apiKey),
// registered for this web app in Firebase Console > App Check. Empty = App Check off.
const APP_CHECK_SITE_KEY = '6Ld2c0YuAAAAAIRLnPfdUGuMB-p3SQ9ein9V_Xef';
if (APP_CHECK_SITE_KEY && firebase.appCheck) {
  try {
    // Local testing only: prints a debug token in the console to register in the console.
    if (location.hostname === 'localhost' || location.hostname === '127.0.0.1') self.FIREBASE_APPCHECK_DEBUG_TOKEN = true;
    firebase.appCheck().activate(new firebase.appCheck.ReCaptchaEnterpriseProvider(APP_CHECK_SITE_KEY), true); // true = auto-refresh tokens
  } catch (e) { console.warn('App Check could not start:', e); }
}
const db        = firebase.firestore();
const auth      = firebase.auth();
const storage   = firebase.storage();
const functions = firebase.functions(); // Payment Distribution & Settlement Engine callables

// ============================================
//  HOW TO GET THESE VALUES:
//  1. Go to https://console.firebase.google.com
//  2. Select your MedNU project
//  3. Click the gear icon → Project Settings
//  4. Scroll to "Your apps" → Web app
//  5. Copy the firebaseConfig object and paste above
// ============================================
