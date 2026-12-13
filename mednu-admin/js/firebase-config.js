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
// token, so paste the reCAPTCHA v3 SITE key here once it is registered in
// Firebase Console > App Check > Apps > (web app) > reCAPTCHA v3. The site key is
// public by design (like apiKey). Until it is set, App Check stays off here.
const APP_CHECK_SITE_KEY = '';
if (APP_CHECK_SITE_KEY && firebase.appCheck) {
  try {
    // Local testing only: prints a debug token in the console to register in the console.
    if (location.hostname === 'localhost' || location.hostname === '127.0.0.1') self.FIREBASE_APPCHECK_DEBUG_TOKEN = true;
    firebase.appCheck().activate(APP_CHECK_SITE_KEY, true); // true = auto-refresh tokens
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
