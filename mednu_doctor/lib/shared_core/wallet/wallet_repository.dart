import 'dart:async';
import 'package:cloud_firestore/cloud_firestore.dart';
import 'wallet_models.dart';

/// Abstraction the Shared Core wallet providers depend on, so a real
/// ledger-backed implementation (balance + `walletTransactions` collection,
/// per the platform architecture) can be dropped in later for any role
/// without changing a single UI widget.
abstract class WalletRepository {
  Stream<WalletSummary> streamSummary(String uid);
}

/// Today's only implementation. There is no `wallet`/`transactions`
/// collection in this codebase yet — "earnings" is a client-side
/// aggregation over `appointments.fee`, exactly like
/// `features/earnings/screens/doctor_earnings_screen.dart` already does.
/// This class reads the *same* fields that screen reads
/// (`doctorId`, `status`, `fee`, `patientName`, `createdAt`) and changes
/// nothing about that collection or its schema — it's a second reader, not
/// a schema change.
class DoctorAppointmentWalletRepository implements WalletRepository {
  final FirebaseFirestore _db;

  DoctorAppointmentWalletRepository({FirebaseFirestore? firestore})
      : _db = firestore ?? FirebaseFirestore.instance;

  @override
  Stream<WalletSummary> streamSummary(String uid) {
    return _db
        .collection('appointments')
        .where('doctorId', isEqualTo: uid)
        .snapshots()
        .map((snap) {
      num balance = 0;
      num pending = 0;
      final transactions = <WalletTransaction>[];

      for (final doc in snap.docs) {
        final d = doc.data();
        final status = d['status'] as String? ?? '';
        final fee = (d['fee'] as num?) ?? 0;
        final patientName = d['patientName'] as String? ?? 'Patient';
        final createdAt = (d['createdAt'] as Timestamp?)?.toDate() ?? DateTime.now();

        if (status == 'completed') {
          balance += fee;
          transactions.add(WalletTransaction(
            id: doc.id,
            title: 'Consultation — $patientName',
            subtitle: 'Completed',
            amount: fee,
            type: WalletTransactionType.credit,
            date: createdAt,
          ));
        } else if (status == 'upcoming' ||
            status == 'scheduled' ||
            status == 'confirmed' ||
            status == 'booked') {
          pending += fee;
        }
      }

      transactions.sort((a, b) => b.date.compareTo(a.date));

      return WalletSummary(
        balance: balance,
        pendingAmount: pending,
        currency: 'INR',
        transactions: transactions,
      );
    });
  }
}

/// Payment Distribution & Settlement Engine implementation (see
/// functions/index.js) — one real-time, ledger-backed repository shared by
/// every vertical the engine covers (doctor, lab, pharmacy, ambulance,
/// caregiver; see [walletRepositoryProvider]). Reads `provider_wallets/{uid}`
/// for live balance figures and `wallet_ledger` (filtered to this provider's
/// own entries) for transaction history — the exact same two collections
/// the admin Settlement Dashboard reads, so a provider's numbers can never
/// drift from what admin sees. Replaces the old per-vertical
/// `*TransactionWalletRepository` classes below, which read the legacy
/// `lab_transactions`/`pharmacy_transactions`/`ambulance_transactions`/
/// `caregiver_transactions` collections directly (still written for
/// historical/back-compat reasons, but no longer the settlement source of
/// truth — see the settlement engine's doc comment in functions/index.js).
///
/// Both Firestore listeners are merged manually (no rxdart dependency) —
/// either one updating re-emits a fresh [WalletSummary] built from whichever
/// data has arrived so far, so the UI never has to wait for both to load
/// before showing anything.
class SettlementWalletRepository implements WalletRepository {
  final FirebaseFirestore _db;

  /// Resolves the uid this role logs in with to the id the settlement engine
  /// actually keys `provider_wallets`/`wallet_ledger` by. Every role except
  /// Hospital settles by its own uid (the default, an identity resolve).
  /// Hospital settles by the `hospitals/{hospitalId}` catalog id instead — a
  /// billing-desk login isn't itself the earning entity (see
  /// _PROVIDER_FIELD_BY_SERVICE in functions/index.js and
  /// isHospitalPartnerFor() in firestore.rules) — so [HospitalWalletRepository]
  /// overrides this to look up `hospital_profiles/{uid}.hospitalId` first.
  final Future<String> Function(FirebaseFirestore db, String uid) resolveProviderId;

  SettlementWalletRepository({FirebaseFirestore? firestore})
      : _db = firestore ?? FirebaseFirestore.instance,
        resolveProviderId = _identityProviderId;

  SettlementWalletRepository._withResolver(
    this.resolveProviderId, {
    FirebaseFirestore? firestore,
  }) : _db = firestore ?? FirebaseFirestore.instance;

  static Future<String> _identityProviderId(FirebaseFirestore db, String uid) async => uid;

  @override
  Stream<WalletSummary> streamSummary(String uid) {
    late final StreamController<WalletSummary> controller;
    StreamSubscription? walletSub;
    StreamSubscription? ledgerSub;
    DateTime? nextPayoutDate;

    Map<String, dynamic>? walletData;
    List<WalletTransaction> transactions = const [];

    Future<void> loadNextPayoutDate() async {
      try {
        final cfg = await _db.collection('settlement_config').doc('global').get();
        final frequency = cfg.data()?['frequency'] as String? ?? 'daily';
        final now = DateTime.now();
        switch (frequency) {
          case 'daily':
            nextPayoutDate = DateTime(now.year, now.month, now.day + 1);
            break;
          case 'weekly':
            nextPayoutDate = now.add(Duration(days: 8 - now.weekday));
            break;
          case 'monthly':
            nextPayoutDate = DateTime(now.month == 12 ? now.year + 1 : now.year, now.month == 12 ? 1 : now.month + 1, 1);
            break;
          default: // 'manual' — admin-triggered, no fixed schedule
            nextPayoutDate = null;
        }
      } catch (_) {
        nextPayoutDate = null;
      }
    }

    void emit() {
      if (controller.isClosed) return;
      final balance = (walletData?['availableBalance'] as num?) ?? 0;
      final pending = (walletData?['pendingEarnings'] as num?) ?? 0;
      final paidThisMonth = (walletData?['paidThisMonth'] as num?) ?? 0;
      controller.add(WalletSummary(
        balance: balance,
        pendingAmount: pending,
        currency: 'INR',
        transactions: transactions,
        paidThisMonth: paidThisMonth,
        nextPayoutDate: nextPayoutDate,
      ));
    }

    controller = StreamController<WalletSummary>.broadcast(
      onListen: () async {
        await loadNextPayoutDate();
        final providerId = await resolveProviderId(_db, uid);
        walletSub = _db.collection('provider_wallets').doc(providerId).snapshots().listen((snap) {
          walletData = snap.data();
          emit();
        }, onError: (_) {});
        ledgerSub = _db
            .collection('wallet_ledger')
            .where('uid', isEqualTo: providerId)
            .orderBy('createdAt', descending: true)
            .limit(100)
            .snapshots()
            .listen((snap) {
          transactions = snap.docs.map(_toTransaction).toList();
          emit();
        }, onError: (_) {});
      },
      onCancel: () {
        walletSub?.cancel();
        ledgerSub?.cancel();
      },
    );

    return controller.stream;
  }

  WalletTransaction _toTransaction(QueryDocumentSnapshot<Map<String, dynamic>> doc) {
    final d = doc.data();
    final amount = (d['amount'] as num?) ?? 0;
    final category = d['category'] as String? ?? '';
    final title = d['title'] as String? ??
        (category == 'provider_settlement' ? 'Settlement Paid' : 'Earnings');
    final createdAt = (d['createdAt'] as Timestamp?)?.toDate() ?? DateTime.now();
    return WalletTransaction(
      id: doc.id,
      title: title,
      subtitle: category == 'provider_settlement'
          ? 'Paid out'
          : (d['isTest'] == true ? 'Test booking · pending' : 'Pending settlement'),
      amount: amount,
      type: d['type'] == 'debit' ? WalletTransactionType.debit : WalletTransactionType.credit,
      date: createdAt,
    );
  }
}

/// Hospital's [SettlementWalletRepository] variant — resolves the
/// billing-desk uid to its linked `hospitals/{hospitalId}` catalog id (via
/// `hospital_profiles/{uid}.hospitalId`) before reading
/// `provider_wallets`/`wallet_ledger`, since that's what the settlement
/// engine actually keys hospital earnings by. Falls back to the raw uid if
/// the profile doc or its `hospitalId` isn't there yet (e.g. still pending
/// Director approval) — the wallet just reads as empty until then, same as
/// any other role would.
class HospitalWalletRepository extends SettlementWalletRepository {
  HospitalWalletRepository({FirebaseFirestore? firestore})
      : super._withResolver(_resolveHospitalId, firestore: firestore);

  static Future<String> _resolveHospitalId(FirebaseFirestore db, String uid) async {
    try {
      final profile = await db.collection('hospital_profiles').doc(uid).get();
      final hospitalId = profile.data()?['hospitalId'] as String?;
      return (hospitalId != null && hospitalId.isNotEmpty) ? hospitalId : uid;
    } catch (_) {
      return uid;
    }
  }
}

/// Physiotherapy/Counselling implementation — [SettlementWalletRepository]
/// (`provider_wallets`/`wallet_ledger`) plus a merged read of the legacy
/// `physio_transactions`/`counselling_transactions` ledger.
///
/// Why both: `onPhysioSessionStatusChange`/`onCounsellingSessionStatusChange`
/// (functions/index.js) already call `_transitionPaymentToEligible` on every
/// session completion, so these two roles ARE full settlement-engine
/// participants on the backend — `provider_wallets`/`wallet_ledger` is the
/// correct, authoritative source once real payments exist. But that backend
/// call is a no-op until a real `payments` doc exists (see
/// `_transitionPaymentToEligible`'s own guard), and real payments may still be
/// switched off (`app_config/payments`; no booking has gone through `capturePayment` then), so
/// `provider_wallets` is empty for every current physiotherapist/counsellor.
/// Meanwhile the legacy ledger credit in those same trigger functions is
/// unconditional on every completion regardless of payment status, and is
/// the ONLY thing populated today — it's what these two roles have always
/// seen in their Earnings screen. Reading `provider_wallets` alone the
/// moment payments go live would be correct going forward but would erase
/// every already-completed session's earnings history that's visible today.
/// Merging both, with the legacy entries clearly subtitled as "Recorded" vs
/// the settlement engine's "Pending settlement"/"Paid out", keeps that
/// history visible while making the settlement engine's real balance figures
/// (which is what actually gets transferred) the authoritative `balance`/
/// `pendingAmount`/`paidThisMonth` once they start populating.
class SettlementWithLegacyWalletRepository implements WalletRepository {
  final FirebaseFirestore _db;
  final String _legacyCollection;
  final String _legacyProviderIdField;

  SettlementWithLegacyWalletRepository({
    required String legacyCollection,
    required String legacyProviderIdField,
    FirebaseFirestore? firestore,
  })  : _legacyCollection = legacyCollection,
        _legacyProviderIdField = legacyProviderIdField,
        _db = firestore ?? FirebaseFirestore.instance;

  @override
  Stream<WalletSummary> streamSummary(String uid) {
    late final StreamController<WalletSummary> controller;
    StreamSubscription? walletSub;
    StreamSubscription? ledgerSub;
    StreamSubscription? legacySub;
    DateTime? nextPayoutDate;

    Map<String, dynamic>? walletData;
    List<WalletTransaction> settlementTransactions = const [];
    List<WalletTransaction> legacyTransactions = const [];

    Future<void> loadNextPayoutDate() async {
      try {
        final cfg = await _db.collection('settlement_config').doc('global').get();
        final frequency = cfg.data()?['frequency'] as String? ?? 'daily';
        final now = DateTime.now();
        switch (frequency) {
          case 'daily':
            nextPayoutDate = DateTime(now.year, now.month, now.day + 1);
            break;
          case 'weekly':
            nextPayoutDate = now.add(Duration(days: 8 - now.weekday));
            break;
          case 'monthly':
            nextPayoutDate = DateTime(
                now.month == 12 ? now.year + 1 : now.year, now.month == 12 ? 1 : now.month + 1, 1);
            break;
          default:
            nextPayoutDate = null;
        }
      } catch (_) {
        nextPayoutDate = null;
      }
    }

    void emit() {
      if (controller.isClosed) return;
      final balance = (walletData?['availableBalance'] as num?) ?? 0;
      final pending = (walletData?['pendingEarnings'] as num?) ?? 0;
      final paidThisMonth = (walletData?['paidThisMonth'] as num?) ?? 0;
      // A test-mode settlement credit (`test:service_requests:<sessionId>`,
      // see _creditTestEarningsTx in functions/index.js) and the legacy
      // ledger row describe the SAME completed session. The Earnings
      // screens sum this list for Today/Week/Month, so keep only the
      // settlement row (net of commission) to avoid counting it twice.
      final settlementIds = {for (final t in settlementTransactions) t.id};
      final combined = [
        ...settlementTransactions,
        ...legacyTransactions
            .where((t) => !settlementIds.contains('test:service_requests:${t.id}')),
      ]..sort((a, b) => b.date.compareTo(a.date));
      controller.add(WalletSummary(
        balance: balance,
        pendingAmount: pending,
        currency: 'INR',
        transactions: combined,
        paidThisMonth: paidThisMonth,
        nextPayoutDate: nextPayoutDate,
      ));
    }

    controller = StreamController<WalletSummary>.broadcast(
      onListen: () async {
        await loadNextPayoutDate();
        walletSub = _db.collection('provider_wallets').doc(uid).snapshots().listen((snap) {
          walletData = snap.data();
          emit();
        }, onError: (_) {});
        ledgerSub = _db
            .collection('wallet_ledger')
            .where('uid', isEqualTo: uid)
            .orderBy('createdAt', descending: true)
            .limit(100)
            .snapshots()
            .listen((snap) {
          settlementTransactions = snap.docs.map(_toSettlementTransaction).toList();
          emit();
        }, onError: (_) {});
        legacySub = _db
            .collection(_legacyCollection)
            .where(_legacyProviderIdField, isEqualTo: uid)
            .orderBy('createdAt', descending: true)
            .limit(100)
            .snapshots()
            .listen((snap) {
          legacyTransactions = snap.docs.map(_toLegacyTransaction).toList();
          emit();
        }, onError: (_) {});
      },
      onCancel: () {
        walletSub?.cancel();
        ledgerSub?.cancel();
        legacySub?.cancel();
      },
    );

    return controller.stream;
  }

  WalletTransaction _toSettlementTransaction(QueryDocumentSnapshot<Map<String, dynamic>> doc) {
    final d = doc.data();
    final amount = (d['amount'] as num?) ?? 0;
    final category = d['category'] as String? ?? '';
    final title = d['title'] as String? ??
        (category == 'provider_settlement' ? 'Settlement Paid' : 'Earnings');
    final createdAt = (d['createdAt'] as Timestamp?)?.toDate() ?? DateTime.now();
    return WalletTransaction(
      id: doc.id,
      title: title,
      subtitle: category == 'provider_settlement'
          ? 'Paid out'
          : (d['isTest'] == true ? 'Test booking · pending' : 'Pending settlement'),
      amount: amount,
      type: d['type'] == 'debit' ? WalletTransactionType.debit : WalletTransactionType.credit,
      date: createdAt,
    );
  }

  WalletTransaction _toLegacyTransaction(QueryDocumentSnapshot<Map<String, dynamic>> doc) {
    final d = doc.data();
    final amount = (d['amount'] as num?) ?? 0;
    final patientName = d['patientName'] as String? ?? 'Patient';
    final createdAt = (d['createdAt'] as Timestamp?)?.toDate() ?? DateTime.now();
    return WalletTransaction(
      id: doc.id,
      title: 'Session — $patientName',
      // Distinct from the settlement engine's own labels above — this is a
      // real completed session's value, recorded before/without a real
      // payment ever being captured for it, not yet part of any settlement
      // batch (and never will be unless capturePayment starts running for
      // this booking).
      subtitle: 'Recorded',
      amount: amount,
      type: WalletTransactionType.credit,
      date: createdAt,
    );
  }
}

/// Lab & Diagnostics implementation — legacy direct read of the immutable
/// `lab_transactions` ledger (see `functions/index.js`,
/// `onDiagnosticBookingStatusChange`). Superseded by
/// [SettlementWalletRepository] above for the wallet screen; kept here for
/// any other code still reading it directly.
class LabTransactionWalletRepository implements WalletRepository {
  final FirebaseFirestore _db;

  LabTransactionWalletRepository({FirebaseFirestore? firestore})
      : _db = firestore ?? FirebaseFirestore.instance;

  @override
  Stream<WalletSummary> streamSummary(String uid) {
    return _db
        .collection('lab_transactions')
        .where('labId', isEqualTo: uid)
        .snapshots()
        .map((snap) {
      num balance = 0;
      final transactions = <WalletTransaction>[];

      for (final doc in snap.docs) {
        final d = doc.data();
        final amount = (d['amount'] as num?) ?? 0;
        final testName = d['testName'] as String? ?? 'Diagnostic Test';
        final patientName = d['patientName'] as String? ?? 'Patient';
        final createdAt = (d['createdAt'] as Timestamp?)?.toDate() ?? DateTime.now();

        balance += amount;
        transactions.add(WalletTransaction(
          id: doc.id,
          title: '$testName — $patientName',
          subtitle: 'Completed',
          amount: amount,
          type: WalletTransactionType.credit,
          date: createdAt,
        ));
      }

      transactions.sort((a, b) => b.date.compareTo(a.date));

      return WalletSummary(
        balance: balance,
        pendingAmount: 0,
        currency: 'INR',
        transactions: transactions,
      );
    });
  }
}

/// Ambulance implementation — backed by the real, immutable
/// `ambulance_transactions` ledger (see `functions/index.js`,
/// `onAmbulanceRequestStatusChange`), which is the only writer. Same shape
/// as [LabTransactionWalletRepository]: `balance` is the sum of ledger rows,
/// not a derived snapshot of operational records.
class AmbulanceTransactionWalletRepository implements WalletRepository {
  final FirebaseFirestore _db;

  AmbulanceTransactionWalletRepository({FirebaseFirestore? firestore})
      : _db = firestore ?? FirebaseFirestore.instance;

  @override
  Stream<WalletSummary> streamSummary(String uid) {
    return _db
        .collection('ambulance_transactions')
        .where('ambulanceId', isEqualTo: uid)
        .snapshots()
        .map((snap) {
      num balance = 0;
      final transactions = <WalletTransaction>[];

      for (final doc in snap.docs) {
        final d = doc.data();
        final amount = (d['amount'] as num?) ?? 0;
        final patientName = d['patientName'] as String? ?? 'Patient';
        final createdAt = (d['createdAt'] as Timestamp?)?.toDate() ?? DateTime.now();

        balance += amount;
        transactions.add(WalletTransaction(
          id: doc.id,
          title: 'Ambulance trip — $patientName',
          subtitle: 'Completed',
          amount: amount,
          type: WalletTransactionType.credit,
          date: createdAt,
        ));
      }

      transactions.sort((a, b) => b.date.compareTo(a.date));

      return WalletSummary(
        balance: balance,
        pendingAmount: 0,
        currency: 'INR',
        transactions: transactions,
      );
    });
  }
}

/// Caregiver implementation — backed by the real, immutable
/// `caregiver_transactions` ledger (see `functions/index.js`,
/// `onCaregiverVisitStatusChange`), which is the only writer.
class CaregiverTransactionWalletRepository implements WalletRepository {
  final FirebaseFirestore _db;

  CaregiverTransactionWalletRepository({FirebaseFirestore? firestore})
      : _db = firestore ?? FirebaseFirestore.instance;

  @override
  Stream<WalletSummary> streamSummary(String uid) {
    return _db
        .collection('caregiver_transactions')
        .where('caregiverId', isEqualTo: uid)
        .snapshots()
        .map((snap) {
      num balance = 0;
      final transactions = <WalletTransaction>[];

      for (final doc in snap.docs) {
        final d = doc.data();
        final amount = (d['amount'] as num?) ?? 0;
        final patientName = d['patientName'] as String? ?? 'Patient';
        final createdAt = (d['createdAt'] as Timestamp?)?.toDate() ?? DateTime.now();

        balance += amount;
        transactions.add(WalletTransaction(
          id: doc.id,
          title: 'Home visit — $patientName',
          subtitle: 'Completed',
          amount: amount,
          type: WalletTransactionType.credit,
          date: createdAt,
        ));
      }

      transactions.sort((a, b) => b.date.compareTo(a.date));

      return WalletSummary(
        balance: balance,
        pendingAmount: 0,
        currency: 'INR',
        transactions: transactions,
      );
    });
  }
}

/// Pharmacy & Medical Equipment implementation — backed by the real,
/// immutable `pharmacy_transactions` ledger (see `functions/index.js`,
/// `onPharmacyOrderStatusChange`), which is the only writer. Same shape as
/// [LabTransactionWalletRepository]: `balance` is the sum of ledger rows.
class PharmacyTransactionWalletRepository implements WalletRepository {
  final FirebaseFirestore _db;

  PharmacyTransactionWalletRepository({FirebaseFirestore? firestore})
      : _db = firestore ?? FirebaseFirestore.instance;

  @override
  Stream<WalletSummary> streamSummary(String uid) {
    return _db
        .collection('pharmacy_transactions')
        .where('pharmacyId', isEqualTo: uid)
        .snapshots()
        .map((snap) {
      num balance = 0;
      final transactions = <WalletTransaction>[];

      for (final doc in snap.docs) {
        final d = doc.data();
        final amount = (d['amount'] as num?) ?? 0;
        final orderType = d['orderType'] as String? ?? 'medicine';
        final patientName = d['patientName'] as String? ?? 'Patient';
        final createdAt = (d['createdAt'] as Timestamp?)?.toDate() ?? DateTime.now();

        balance += amount;
        transactions.add(WalletTransaction(
          id: doc.id,
          title: '${orderType == 'equipment' ? 'Equipment order' : 'Medicine order'} — $patientName',
          subtitle: 'Delivered',
          amount: amount,
          type: WalletTransactionType.credit,
          date: createdAt,
        ));
      }

      transactions.sort((a, b) => b.date.compareTo(a.date));

      return WalletSummary(
        balance: balance,
        pendingAmount: 0,
        currency: 'INR',
        transactions: transactions,
      );
    });
  }
}

/// Physiotherapy implementation — backed by the real, immutable
/// `physio_transactions` ledger (see `functions/index.js`,
/// `onPhysioSessionStatusChange`), which is the only writer. Same shape as
/// [LabTransactionWalletRepository].
class PhysioTransactionWalletRepository implements WalletRepository {
  final FirebaseFirestore _db;

  PhysioTransactionWalletRepository({FirebaseFirestore? firestore})
      : _db = firestore ?? FirebaseFirestore.instance;

  @override
  Stream<WalletSummary> streamSummary(String uid) {
    return _db
        .collection('physio_transactions')
        .where('physiotherapistId', isEqualTo: uid)
        .snapshots()
        .map((snap) {
      num balance = 0;
      final transactions = <WalletTransaction>[];

      for (final doc in snap.docs) {
        final d = doc.data();
        final amount = (d['amount'] as num?) ?? 0;
        final patientName = d['patientName'] as String? ?? 'Patient';
        final createdAt = (d['createdAt'] as Timestamp?)?.toDate() ?? DateTime.now();

        balance += amount;
        transactions.add(WalletTransaction(
          id: doc.id,
          title: 'Physiotherapy session — $patientName',
          subtitle: 'Completed',
          amount: amount,
          type: WalletTransactionType.credit,
          date: createdAt,
        ));
      }

      transactions.sort((a, b) => b.date.compareTo(a.date));

      return WalletSummary(
        balance: balance,
        pendingAmount: 0,
        currency: 'INR',
        transactions: transactions,
      );
    });
  }
}

/// Counselling implementation — backed by the real, immutable
/// `counselling_transactions` ledger (see `functions/index.js`,
/// `onCounsellingSessionStatusChange`), which is the only writer. Same shape
/// as [LabTransactionWalletRepository].
class CounsellingTransactionWalletRepository implements WalletRepository {
  final FirebaseFirestore _db;

  CounsellingTransactionWalletRepository({FirebaseFirestore? firestore})
      : _db = firestore ?? FirebaseFirestore.instance;

  @override
  Stream<WalletSummary> streamSummary(String uid) {
    return _db
        .collection('counselling_transactions')
        .where('counsellorId', isEqualTo: uid)
        .snapshots()
        .map((snap) {
      num balance = 0;
      final transactions = <WalletTransaction>[];

      for (final doc in snap.docs) {
        final d = doc.data();
        final amount = (d['amount'] as num?) ?? 0;
        final patientName = d['patientName'] as String? ?? 'Patient';
        final createdAt = (d['createdAt'] as Timestamp?)?.toDate() ?? DateTime.now();

        balance += amount;
        transactions.add(WalletTransaction(
          id: doc.id,
          title: 'Counselling session — $patientName',
          subtitle: 'Completed',
          amount: amount,
          type: WalletTransactionType.credit,
          date: createdAt,
        ));
      }

      transactions.sort((a, b) => b.date.compareTo(a.date));

      return WalletSummary(
        balance: balance,
        pendingAmount: 0,
        currency: 'INR',
        transactions: transactions,
      );
    });
  }
}

/// Superseded — nutritionist now settles through the real Payment
/// Distribution & Settlement Engine (`onNutritionAppointmentSettlement` in
/// functions/index.js writes `provider_wallets`/`wallet_ledger` like every
/// other role), so [walletRepositoryProvider] routes it to
/// [SettlementWalletRepository] instead. Left unreferenced rather than
/// deleted; this client-side aggregation over `nutrition_appointments.fee`
/// never reflected commission deductions or actual payout status, only the
/// raw booked fee.
class NutritionAppointmentWalletRepository implements WalletRepository {
  final FirebaseFirestore _db;

  NutritionAppointmentWalletRepository({FirebaseFirestore? firestore})
      : _db = firestore ?? FirebaseFirestore.instance;

  @override
  Stream<WalletSummary> streamSummary(String uid) {
    return _db
        .collection('nutrition_appointments')
        .where('nutritionistId', isEqualTo: uid)
        .snapshots()
        .map((snap) {
      num balance = 0;
      num pending = 0;
      final transactions = <WalletTransaction>[];

      for (final doc in snap.docs) {
        final d = doc.data();
        final status = d['status'] as String? ?? '';
        final fee = (d['fee'] as num?) ?? 0;
        final patientName = d['userName'] as String? ?? 'Patient';
        final createdAt = (d['createdAt'] as Timestamp?)?.toDate() ?? DateTime.now();

        if (status == 'completed') {
          balance += fee;
          transactions.add(WalletTransaction(
            id: doc.id,
            title: 'Dietician session — $patientName',
            subtitle: 'Completed',
            amount: fee,
            type: WalletTransactionType.credit,
            date: createdAt,
          ));
        } else if (status == 'pending' || status == 'confirmed') {
          pending += fee;
        }
      }

      transactions.sort((a, b) => b.date.compareTo(a.date));

      return WalletSummary(
        balance: balance,
        pendingAmount: pending,
        currency: 'INR',
        transactions: transactions,
      );
    });
  }
}
