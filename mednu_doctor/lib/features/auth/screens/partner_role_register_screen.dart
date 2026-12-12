import 'package:mednu_doctor/core/widgets/status_switch.dart';
import 'dart:io';

import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:image_picker/image_picker.dart';
import '../../../shared_core/legal/partner_legal_screen.dart';
import '../../../core/constants/app_colors.dart';
import '../../../core/constants/app_text_styles.dart';
import '../../../core/router/app_router.dart';
import '../../../core/services/fcm_service.dart';
import '../../../core/services/feedback_service.dart';
import '../../../core/utils/validators.dart';
import '../../../core/widgets/ux_widgets.dart';
import '../../../features/location/models/precise_address.dart';
import '../../../features/location/screens/map_location_picker_screen.dart';
import '../../../shared_core/documents/partner_document_models.dart';
import '../../../shared_core/documents/partner_document_service.dart';
import '../../../shared_core/documents/partner_other_documents.dart';
import '../../../shared_core/documents/staff_details_form.dart';
import '../../../shared_core/models/app_role.dart';
import '../../ambulance/services/ambulance_profile_service.dart';
import '../../ambulance/widgets/vehicle_type_picker.dart';
import '../../caregiver/services/caregiver_profile_service.dart';
import '../../counselling/services/counselling_profile_service.dart';
import '../../equipment/models/equipment_profile.dart';
import '../../equipment/services/equipment_profile_service.dart';
import '../../hospital_billing/services/hospital_profile_service.dart';
import '../../lab/models/lab_profile.dart';
import '../../lab/services/lab_profile_service.dart';
import '../../nutrition/services/nutritionist_profile_service.dart';
import '../../pharmacy/models/pharmacy_profile.dart';
import '../../pharmacy/services/pharmacy_profile_service.dart';
import '../../physiotherapy/services/physio_profile_service.dart';
import '../services/doctor_auth_service.dart';

/// Registration for a brand-new non-Doctor partner account (Lab, Pharmacy,
/// Ambulance, Caregiver).
///
/// One screen parameterised by [role] rather than four near-identical
/// screens. It writes exactly two documents, in this order:
///
///  1. `doctors/{uid}` — the universal base identity document every role in
///     this app shares (`currentUserProvider` reads it regardless of role).
///     It is written sparsely on purpose: no `specialty`/`fee`/
///     `qualifications`, and `status: 'pending'` to match Doctor
///     registration's own default, so a partner account never surfaces in
///     the patient-facing doctor directory (which requires `status ==
///     'active'`). Crucially it carries `roles: [<role>]` — the field
///     `roleEngineProvider` reads and which nothing else in this codebase
///     has ever written.
///  2. `{role}_profiles/{uid}` — the role-specific operational profile, via
///     that role's existing `createProfile(...)`. No service method is
///     modified here; they are only called.
///
/// The Doctor role never reaches this screen — it keeps
/// `DoctorRegisterScreen` untouched.
class PartnerRoleRegisterScreen extends StatefulWidget {
  final AppRole role;

  const PartnerRoleRegisterScreen({super.key, required this.role});

  @override
  State<PartnerRoleRegisterScreen> createState() =>
      _PartnerRoleRegisterScreenState();
}

class _PartnerRoleRegisterScreenState extends State<PartnerRoleRegisterScreen> {
  final _formKey = GlobalKey<FormState>();

  // Shared / Lab / Pharmacy / Caregiver
  final _nameCtrl = TextEditingController();
  final _licenseCtrl = TextEditingController();
  final _addressCtrl = TextEditingController();
  double? _addressLat;
  double? _addressLng;
  String _addressCity = '';
  final _phoneCtrl = TextEditingController();
  final _emailCtrl = TextEditingController();
  bool _deliveryAvailable = true;
  final _selectedServices = <String>{};
  final _selectedCategories = <String>{};

  // Ambulance
  final _plateCtrl = TextEditingController();
  // Ambulance vehicle type is picked from a list (canonical key + label).
  String? _vehicleTypeKey;
  String _vehicleTypeLabel = '';
  final _driverNameCtrl = TextEditingController();
  final _driverPhoneCtrl = TextEditingController();
  final _driverLicenseCtrl = TextEditingController();
  final _equipmentCtrl = TextEditingController();

  // Caregiver / Physiotherapist / Nutritionist
  final _certificationsCtrl = TextEditingController();
  final _specialtiesCtrl = TextEditingController();
  final _hourlyRateCtrl = TextEditingController();
  // Care Assistant only — the other three duration tiers the patient app
  // offers (hourly reuses `_hourlyRateCtrl`).
  final _rateHalfDayCtrl = TextEditingController();
  final _rateFullDayCtrl = TextEditingController();
  final _rateMultiDayCtrl = TextEditingController();

  // Caregiver only — which patient-facing listing this profile mirrors into
  // (see `onCaregiverProfileWriteForVisibility`, functions/index.js) and the
  // gender shown/filtered on that listing. Neither was ever collected before,
  // so a new caregiver's `care_assistants`/`caregivers` listing was missing
  // both fields until edited later.
  final String _caregiverServiceType = 'caregiver';

  // Care Assistant only — freelancer, or working for an organisation (in which
  // case the organisation's name, address and contact number are collected).
  bool _careAssistantInOrg = false;
  final _orgNameCtrl = TextEditingController();
  final _orgAddressCtrl = TextEditingController();
  final _orgPhoneCtrl = TextEditingController();
  String _caregiverGender = 'Female';
  // Shared across Caregiver/Physiotherapist/Nutritionist — the admin panel's
  // partner detail view shows "Experience" for all three (see app.js's
  // per-role `fields` list) but only one role's fields ever render per
  // screen instance, so one controller is enough.
  final _experienceCtrl = TextEditingController();

  // Nutritionist — city has no map picker (the profile stores no lat/lng
  // for this role, unlike Lab/Pharmacy/Physiotherapist), so it's a plain
  // text field rather than `_addressPickerField`.
  final _cityCtrl = TextEditingController();
  final _bioCtrl = TextEditingController();

  // Physiotherapist — priced per consultation mode rather than one flat
  // rate. Online and home-visit are offered by default; in-clinic is
  // opt-in (not every physiotherapist has a clinic to see patients at).
  final _onlineRateCtrl = TextEditingController();
  final _homeRateCtrl = TextEditingController();
  final _clinicRateCtrl = TextEditingController();
  bool _offersClinicVisit = false;

  // Nutritionist (languages spoken — matches the doctor registration list so
  // the patient app's language filter has one consistent set of values).
  static const _allLanguages = [
    'English', 'Telugu', 'Hindi', 'Tamil', 'Kannada',
    'Malayalam', 'Marathi', 'Bengali',
  ];
  final _selectedLanguages = <String>{'English'};

  bool _saving = false;
  bool _declarationAccepted = false;
  bool _termsAccepted = false;

  // Verification documents, keyed by canonical docType — picked here and
  // held locally, uploaded once the profile document exists (during
  // _submit()). Required before submission so the pending-review screen
  // never needs its own upload step.
  final Map<String, File?> _pickedDocs = {};

  /// Titles of the optional extra documents (`other_doc_N`), whose picked
  /// files live in [_pickedDocs] under the same key.
  final Map<String, String> _otherDocLabels = {};

  // Typed "Details" for the Lab Technician / Specialist / Pharmacist document
  // slots (Lab, Pharmacy, Equipment only). Stored as `staffDetails`.
  late final StaffDetailsController? _staff =
      StaffDetails.appliesTo(widget.role.documentTypeKey)
          ? StaffDetailsController(widget.role.documentTypeKey)
          : null;

  AppRole get _role => widget.role;

  @override
  void initState() {
    super.initState();
    // Phone is already verified by OTP at this point — pre-fill it so the
    // partner does not retype it, exactly as Doctor registration does.
    final authPhone = FirebaseAuth.instance.currentUser?.phoneNumber ?? '';
    _phoneCtrl.text = authPhone;
    _driverPhoneCtrl.text = authPhone;
  }

  @override
  void dispose() {
    _nameCtrl.dispose();
    _licenseCtrl.dispose();
    _addressCtrl.dispose();
    _phoneCtrl.dispose();
    _emailCtrl.dispose();
    _plateCtrl.dispose();
    _driverNameCtrl.dispose();
    _driverPhoneCtrl.dispose();
    _driverLicenseCtrl.dispose();
    _equipmentCtrl.dispose();
    _certificationsCtrl.dispose();
    _specialtiesCtrl.dispose();
    _hourlyRateCtrl.dispose();
    _rateHalfDayCtrl.dispose();
    _rateFullDayCtrl.dispose();
    _rateMultiDayCtrl.dispose();
    _experienceCtrl.dispose();
    _cityCtrl.dispose();
    _orgNameCtrl.dispose();
    _orgAddressCtrl.dispose();
    _orgPhoneCtrl.dispose();
    _bioCtrl.dispose();
    _onlineRateCtrl.dispose();
    _homeRateCtrl.dispose();
    _clinicRateCtrl.dispose();
    _staff?.dispose();
    super.dispose();
  }

  /// Same comma-separated parsing the Ambulance vehicle-profile edit dialog
  /// already uses, so a list typed here round-trips identically there.
  List<String> _csv(TextEditingController ctrl) => ctrl.text
      .split(',')
      .map((e) => e.trim())
      .where((e) => e.isNotEmpty)
      .toList();

  /// The human-facing name of this account — also what lands in
  /// `doctors/{uid}.name`. For Ambulance the account is the driver.
  String get _accountName => _role == AppRole.ambulance
      ? _driverNameCtrl.text.trim()
      : _nameCtrl.text.trim();

  /// The contact phone for this account.
  String get _accountPhone => _role == AppRole.ambulance
      ? _driverPhoneCtrl.text.trim()
      : _phoneCtrl.text.trim();

  Future<void> _submit() async {
    if (!(_formKey.currentState?.validate() ?? false)) return;
    final missingDocs = [
      for (final type in PartnerDocumentType.forRole(_role.documentTypeKey))
        // A picked file can vanish (cache cleared, camera temp file) before
        // submit; treat that the same as never having picked one.
        if (!type.optional &&
            (_pickedDocs[type.key] == null || !_pickedDocs[type.key]!.existsSync()))
          type.label,
    ];
    if (missingDocs.isNotEmpty) {
      FeedbackService.showError(
        context,
        'Upload all required documents before submitting: ${missingDocs.join(', ')}.',
      );
      return;
    }
    // Backstop for the inline field errors (the Form validators above already
    // block submit when a required typed detail is missing).
    final staffError = _staff?.firstError();
    if (staffError != null) {
      FeedbackService.showError(context, staffError);
      return;
    }
    if (_role == AppRole.lab && _selectedServices.isEmpty) {
      FeedbackService.showError(context, 'Select at least one service you offer.');
      return;
    }
    if (_role == AppRole.pharmacy && _selectedCategories.isEmpty) {
      FeedbackService.showError(context, 'Select at least one category you stock.');
      return;
    }
    if (_role == AppRole.equipment && _selectedCategories.isEmpty) {
      FeedbackService.showError(context, 'Select at least one equipment category you offer.');
      return;
    }
    if (!_declarationAccepted) {
      FeedbackService.showError(context, 'Please accept the declaration to proceed.');
      return;
    }
    if (!_termsAccepted) {
      FeedbackService.showError(context, 'Please accept the Terms & Conditions to proceed.');
      return;
    }

    final uid = DoctorAuthService.currentUid;
    if (uid == null) {
      FeedbackService.showError(context, 'Session expired. Please login again.');
      context.go(AppRoutes.login);
      return;
    }

    setState(() => _saving = true);
    try {
      // 0 ── Upload the verification files to Storage first. Nothing is
      // written to Firestore yet, so if an upload fails the partner is left
      // on this form with no half-submitted profile in the approval queue.
      final docTypes = PartnerDocumentType.forRole(_role.documentTypeKey);
      final uploadedDocs = <String, Map<String, dynamic>>{};
      if (docTypes.isNotEmpty) {
        final docService = PartnerDocumentService(_role.documentRoleKey, uid);
        for (final type in docTypes) {
          final picked = _pickedDocs[type.key];
          // Optional slot left empty — or its picked file vanished (cache
          // cleared / camera temp file) since the form check above, which only
          // verifies required slots; uploading it would throw and abort the
          // whole submission over a document that is allowed to be absent.
          if (picked == null || !picked.existsSync()) continue;
          uploadedDocs[type.key] =
              await docService.uploadToStorage(docType: type.key, file: picked);
        }
        // Optional extra documents — skipped when none (or the file vanished).
        for (final e in _otherDocLabels.entries) {
          final picked = _pickedDocs[e.key];
          if (picked == null || !picked.existsSync()) continue;
          uploadedDocs[e.key] = await docService.uploadToStorage(
              docType: e.key, file: picked, label: e.value);
        }
      }

      // 1 ── Base identity document, shared by every role.
      //
      // Two distinct callers reach this screen: OTP verification for a
      // brand-new account (no `doctors/{uid}` doc yet — write it fresh),
      // and an already-registered account adding a second service from
      // the role switcher sheet (a doc already exists — only append the
      // new role, never overwrite the existing name/phone/status/roles).
      final doctorRef = FirebaseFirestore.instance.collection('doctors').doc(uid);
      final existingSnap = await doctorRef.get();

      if (existingSnap.exists) {
        // A legacy account has no `roles` field (the app treats that as
        // Doctor). arrayUnion on a missing field would leave only the new
        // role and silently drop Doctor, so seed it first.
        final rawRoles = existingSnap.data()?['roles'];
        final hasRoles = rawRoles is List && rawRoles.isNotEmpty;
        await doctorRef.update({
          'roles': FieldValue.arrayUnion([
            if (!hasRoles) AppRole.doctor.firestoreValue,
            _role.firestoreValue,
          ]),
          'termsAccepted': true,
          'termsAcceptedAt': FieldValue.serverTimestamp(),
        });
      } else {
        await doctorRef.set({
          'uid': uid,
          'name': _accountName,
          'phone': _accountPhone.isNotEmpty
              ? _accountPhone
              : FirebaseAuth.instance.currentUser?.phoneNumber ?? '',
          'status': 'pending',
          'roles': [_role.firestoreValue],
          'termsAccepted': true,
          'termsAcceptedAt': FieldValue.serverTimestamp(),
          'createdAt': FieldValue.serverTimestamp(),
        });
      }

      // 2 ── Role-specific operational profile.
      await _createRoleProfile(uid);

      // 2b ── Care Assistant affiliation (freelancer vs organisation).
      if (_role == AppRole.careAssistant) {
        await FirebaseFirestore.instance
            .collection(_role.profileCollection)
            .doc(uid)
            .set({
          'affiliationType': _careAssistantInOrg ? 'organisation' : 'freelancer',
          if (_careAssistantInOrg)
            'organisation': {
              'name': _orgNameCtrl.text.trim(),
              'address': _orgAddressCtrl.text.trim(),
              'phone': _orgPhoneCtrl.text.trim(),
            },
        }, SetOptions(merge: true));
      }

      // 2c ── Make sure the push token is on the new role's profile too (best
      // effort, never blocks or fails registration).
      FcmService.syncTokenForCurrentUser(force: true);

      // 3 ── Record the documents uploaded in step 0. Must run after step 2:
      // `_createRoleProfile` writes with a plain (non-merge) `set()`, so
      // recording first would get clobbered. One write, retried, so the
      // documents land together.
      if (uploadedDocs.isNotEmpty) {
        final docService = PartnerDocumentService(_role.documentRoleKey, uid);
        for (var attempt = 1;; attempt++) {
          try {
            await docService.saveDocuments(uploadedDocs);
            break;
          } catch (_) {
            if (attempt == 3) rethrow;
            await Future<void>.delayed(Duration(milliseconds: 400 * attempt));
          }
        }
      }

      if (!mounted) return;
      if (existingSnap.exists) {
        // Adding a role to a working account — that account's own flow
        // keeps working exactly as before; only the new role is pending
        // review. Return to wherever this was opened from instead of the
        // brand-new-account waiting screen.
        FeedbackService.showSuccess(
          context,
          '${_role.label} application submitted — it will appear once approved.',
        );
        // Pop the whole add-service flow (register + role picker), not
        // just this form, so the user lands back where they started.
        Navigator.of(context).popUntil((r) => r.isFirst);
      } else {
        context.go(AppRoutes.verificationPending);
      }
    } catch (e, st) {
      debugPrint('[PartnerRoleRegister] submit failed for role=${_role.firestoreValue}: $e\n$st');
      if (!mounted) return;
      FeedbackService.showError(
        context,
        'Could not submit your application. Please try again.',
      );
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  Future<void> _createRoleProfile(String uid) {
    switch (_role) {
      case AppRole.lab:
        return LabProfileService.createProfile(
          uid: uid,
          name: _nameCtrl.text.trim(),
          licenseNumber: _licenseCtrl.text.trim(),
          address: _addressCtrl.text.trim(),
          latitude: _addressLat,
          longitude: _addressLng,
          phone: _phoneCtrl.text.trim(),
          email: _emailCtrl.text.trim(),
          servicesOffered: _selectedServices.toList(),
          staffDetails: _staff?.toMap(),
        );
      case AppRole.pharmacy:
        return PharmacyProfileService.createProfile(
          uid: uid,
          name: _nameCtrl.text.trim(),
          licenseNumber: _licenseCtrl.text.trim(),
          address: _addressCtrl.text.trim(),
          latitude: _addressLat,
          longitude: _addressLng,
          phone: _phoneCtrl.text.trim(),
          email: _emailCtrl.text.trim(),
          deliveryAvailable: _deliveryAvailable,
          categoriesOffered: _selectedCategories.toList(),
          staffDetails: _staff?.toMap(),
        );
      case AppRole.equipment:
        return EquipmentProfileService.createProfile(
          uid: uid,
          name: _nameCtrl.text.trim(),
          licenseNumber: _licenseCtrl.text.trim(),
          address: _addressCtrl.text.trim(),
          latitude: _addressLat,
          longitude: _addressLng,
          city: _addressCity,
          phone: _phoneCtrl.text.trim(),
          email: _emailCtrl.text.trim(),
          deliveryAvailable: _deliveryAvailable,
          categoriesOffered: _selectedCategories.toList(),
          staffDetails: _staff?.toMap(),
        );
      case AppRole.ambulance:
        return AmbulanceProfileService.createProfile(
          uid: uid,
          plateNumber: _plateCtrl.text.trim(),
          vehicleType: _vehicleTypeLabel,
          vehicleTypeKey: _vehicleTypeKey,
          driverName: _driverNameCtrl.text.trim(),
          driverPhone: _driverPhoneCtrl.text.trim(),
          driverLicense: _driverLicenseCtrl.text.trim(),
          equipment: _csv(_equipmentCtrl),
        );
      case AppRole.caregiver:
        return CaregiverProfileService.createProfile(
          uid: uid,
          name: _nameCtrl.text.trim(),
          certifications: _csv(_certificationsCtrl),
          specialties: _csv(_specialtiesCtrl),
          hourlyRate: num.tryParse(_hourlyRateCtrl.text.trim()) ?? 0,
          experienceYears: int.tryParse(_experienceCtrl.text.trim()) ?? 0,
          phone: _phoneCtrl.text.trim(),
          email: _emailCtrl.text.trim(),
          gender: _caregiverGender,
          serviceType: _caregiverServiceType,
          city: _addressCity,
          lat: _addressLat,
          lng: _addressLng,
        );
      case AppRole.careAssistant:
        final hourly = num.tryParse(_hourlyRateCtrl.text.trim()) ?? 0;
        return CaregiverProfileService.createProfile(
          uid: uid,
          name: _nameCtrl.text.trim(),
          certifications: _csv(_certificationsCtrl),
          specialties: _csv(_specialtiesCtrl),
          hourlyRate: hourly,
          rateHalfDay: num.tryParse(_rateHalfDayCtrl.text.trim()) ?? hourly * 4,
          rateFullDay: num.tryParse(_rateFullDayCtrl.text.trim()) ?? hourly * 8,
          rateMultiDay: num.tryParse(_rateMultiDayCtrl.text.trim()) ?? hourly * 8,
          bio: _bioCtrl.text.trim(),
          languages: _selectedLanguages.toList(),
          experienceYears: int.tryParse(_experienceCtrl.text.trim()) ?? 0,
          phone: _phoneCtrl.text.trim(),
          email: _emailCtrl.text.trim(),
          gender: _caregiverGender,
          serviceType: 'care_assistant',
          city: _addressCity,
          lat: _addressLat,
          lng: _addressLng,
        );
      case AppRole.physiotherapist:
        return PhysioProfileService.createProfile(
          uid: uid,
          name: _nameCtrl.text.trim(),
          certifications: _csv(_certificationsCtrl),
          specialties: _csv(_specialtiesCtrl),
          onlineRate: num.tryParse(_onlineRateCtrl.text.trim()) ?? 0,
          homeRate: num.tryParse(_homeRateCtrl.text.trim()) ?? 0,
          clinicRate: _offersClinicVisit ? (num.tryParse(_clinicRateCtrl.text.trim()) ?? 0) : 0,
          experienceYears: int.tryParse(_experienceCtrl.text.trim()) ?? 0,
          city: _addressCity,
          clinicLat: _addressLat,
          clinicLng: _addressLng,
          languages: _selectedLanguages.toList(),
          phone: _phoneCtrl.text.trim(),
          email: _emailCtrl.text.trim(),
        );
      case AppRole.counsellor:
        return CounsellingProfileService.createProfile(
          uid: uid,
          name: _nameCtrl.text.trim(),
          certifications: _csv(_certificationsCtrl),
          specialties: _csv(_specialtiesCtrl),
          hourlyRate: num.tryParse(_hourlyRateCtrl.text.trim()) ?? 0,
        );
      case AppRole.nutritionist:
        return NutritionistProfileService.createProfile(
          uid: uid,
          name: _nameCtrl.text.trim(),
          qualification: _certificationsCtrl.text.trim(),
          specialization: _specialtiesCtrl.text.trim(),
          consultationFee: num.tryParse(_hourlyRateCtrl.text.trim()) ?? 0,
          languages: _selectedLanguages.toList(),
          experienceYears: int.tryParse(_experienceCtrl.text.trim()) ?? 0,
          city: _cityCtrl.text.trim(),
          bio: _bioCtrl.text.trim(),
          phone: _phoneCtrl.text.trim(),
          email: _emailCtrl.text.trim(),
        );
      case AppRole.hospital:
        return HospitalProfileService.createProfile(
          uid: uid,
          contactName: _nameCtrl.text.trim(),
          phone: _phoneCtrl.text.trim(),
          address: _addressCtrl.text.trim(),
          latitude: _addressLat,
          longitude: _addressLng,
        );
      case AppRole.doctor:
      case AppRole.admin:
        // Unreachable: the role-select screen never routes AppRole.doctor
        // here, and the router falls back to Doctor registration for it.
        // AppRole.admin has no self-registration path at all.
        return Future.value();
    }
  }

  // ── Build ──────────────────────────────────────────────────────────────

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppColors.background,
      body: Form(
        key: _formKey,
        child: CustomScrollView(
          slivers: [
            GradientSliverAppBar(
              headerIcon: _role.icon,
              title: '${_role.label} Registration',
              subtitle: 'Quick details for team review',
              onBack: () {
                // Reached either via go_router (brand-new account, from
                // AppRoutes.partnerRoleSelect) or via a pushed Navigator
                // route (adding a service to an existing account, from the
                // role switcher sheet) — prefer a plain pop when there's a
                // local route to pop back to, so "add a service" doesn't
                // escape into the main router stack.
                if (Navigator.of(context).canPop()) {
                  Navigator.of(context).pop();
                } else {
                  context.go(AppRoutes.partnerRoleSelect);
                }
              },
            ),
            SliverPadding(
              padding: const EdgeInsets.fromLTRB(16, 20, 16, 32),
              sliver: SliverList(
                delegate: SliverChildListDelegate([
                  ..._fieldsForRole(),
                  ..._documentFieldsForRole(),
                  const SizedBox(height: 22),
                  _declarationCard(),
                  const SizedBox(height: 16),
                  _termsCheckbox(),
                  const SizedBox(height: 20),
                  GradientButton(
                    label: 'Submit for Approval',
                    icon: Icons.send_rounded,
                    isLoading: _saving,
                    onTap: (_saving || !_declarationAccepted || !_termsAccepted) ? null : _submit,
                  ),
                  const SizedBox(height: 10),
                  Center(
                    child: Text(
                      'Your application will be reviewed by our admin team.\n'
                      'You will be notified once approved.',
                      textAlign: TextAlign.center,
                      style: AppTextStyles.caption,
                    ),
                  ),
                ]),
              ),
            ),
          ],
        ),
      ),
    );
  }

  /// Each role's field set mirrors exactly what its existing
  /// `createProfile(...)` accepts — no invented fields.
  List<Widget> _fieldsForRole() {
    switch (_role) {
      case AppRole.lab:
        return [
          _field(_nameCtrl, 'Lab / Diagnostic Center Name',
              Icons.storefront_rounded),
          const SizedBox(height: 14),
          _field(_licenseCtrl, 'License / Registration Number',
              Icons.badge_outlined),
          const SizedBox(height: 14),
          _addressPickerField('Lab Address'),
          const SizedBox(height: 14),
          _field(_phoneCtrl, 'Contact Phone', Icons.call_outlined,
              keyboardType: TextInputType.phone, locked: true),
          const SizedBox(height: 14),
          _field(_emailCtrl, 'Email Address', Icons.mail_outline_rounded,
              keyboardType: TextInputType.emailAddress),
          const SizedBox(height: 22),
          const Text('Services You Offer', style: AppTextStyles.h4),
          const SizedBox(height: 10),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: kLabServiceCatalog.map((service) {
              final selected = _selectedServices.contains(service);
              return FilterChip(
                label: Text(service),
                selected: selected,
                onSelected: (v) => setState(() {
                  v ? _selectedServices.add(service) : _selectedServices.remove(service);
                }),
                selectedColor: AppColors.primary.withValues(alpha: 0.14),
                checkmarkColor: AppColors.primary,
                labelStyle: AppTextStyles.labelMedium.copyWith(
                  color: selected ? AppColors.primary : AppColors.textSecondary,
                ),
              );
            }).toList(),
          ),
        ];
      case AppRole.pharmacy:
        return [
          _field(_nameCtrl, 'Pharmacy Name', Icons.storefront_rounded),
          const SizedBox(height: 14),
          _field(_licenseCtrl, 'Drug License Number', Icons.badge_outlined),
          const SizedBox(height: 14),
          _addressPickerField('Pharmacy Address'),
          const SizedBox(height: 14),
          _field(_phoneCtrl, 'Contact Phone', Icons.call_outlined,
              keyboardType: TextInputType.phone, locked: true),
          const SizedBox(height: 14),
          _field(_emailCtrl, 'Email Address', Icons.mail_outline_rounded,
              keyboardType: TextInputType.emailAddress),
          const SizedBox(height: 6),
          LabeledSwitchTile(
            contentPadding: EdgeInsets.zero,
            value: _deliveryAvailable,
            onChanged: (v) => setState(() => _deliveryAvailable = v),
            title: Text('Home delivery available',
                style: AppTextStyles.labelLarge),
            subtitle: Text(
              'Turn off if patients must collect orders in store.',
              style: AppTextStyles.caption,
            ),
          ),
          const SizedBox(height: 16),
          const Text('Categories You Stock', style: AppTextStyles.h4),
          const SizedBox(height: 10),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: kPharmacyCategoryCatalog.map((category) {
              final selected = _selectedCategories.contains(category);
              return FilterChip(
                label: Text(category),
                selected: selected,
                onSelected: (v) => setState(() {
                  v ? _selectedCategories.add(category) : _selectedCategories.remove(category);
                }),
                selectedColor: AppColors.primary.withValues(alpha: 0.14),
                checkmarkColor: AppColors.primary,
                labelStyle: AppTextStyles.labelMedium.copyWith(
                  color: selected ? AppColors.primary : AppColors.textSecondary,
                ),
              );
            }).toList(),
          ),
        ];
      case AppRole.equipment:
        return [
          _field(_nameCtrl, 'Shop / Business Name', Icons.storefront_rounded),
          const SizedBox(height: 14),
          _field(_licenseCtrl, 'Registration / GST Number', Icons.badge_outlined),
          const SizedBox(height: 14),
          _addressPickerField('Shop Address'),
          const SizedBox(height: 14),
          _field(_phoneCtrl, 'Contact Phone', Icons.call_outlined,
              keyboardType: TextInputType.phone, locked: true),
          const SizedBox(height: 14),
          _field(_emailCtrl, 'Email Address', Icons.mail_outline_rounded,
              keyboardType: TextInputType.emailAddress),
          const SizedBox(height: 6),
          LabeledSwitchTile(
            contentPadding: EdgeInsets.zero,
            value: _deliveryAvailable,
            onChanged: (v) => setState(() => _deliveryAvailable = v),
            title: Text('Home delivery available',
                style: AppTextStyles.labelLarge),
            subtitle: Text(
              'Turn off if patients must collect equipment from your shop.',
              style: AppTextStyles.caption,
            ),
          ),
          const SizedBox(height: 16),
          const Text('Equipment You Offer', style: AppTextStyles.h4),
          const SizedBox(height: 10),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: kEquipmentCategoryCatalog.map((category) {
              final selected = _selectedCategories.contains(category);
              return FilterChip(
                label: Text(category),
                selected: selected,
                onSelected: (v) => setState(() {
                  v ? _selectedCategories.add(category) : _selectedCategories.remove(category);
                }),
                selectedColor: AppColors.primary.withValues(alpha: 0.14),
                checkmarkColor: AppColors.primary,
                labelStyle: AppTextStyles.labelMedium.copyWith(
                  color: selected ? AppColors.primary : AppColors.textSecondary,
                ),
              );
            }).toList(),
          ),
        ];
      case AppRole.ambulance:
        return [
          _field(_plateCtrl, 'Vehicle Plate Number',
              Icons.confirmation_number_outlined),
          const SizedBox(height: 14),
          VehicleTypePicker(
            value: _vehicleTypeKey,
            helperText: 'Your rate range depends on the vehicle type.',
            onChanged: (key, label) => setState(() {
              _vehicleTypeKey = key;
              _vehicleTypeLabel = label;
            }),
          ),
          const SizedBox(height: 14),
          _field(_driverNameCtrl, 'Driver Full Name', Icons.person_outline),
          const SizedBox(height: 14),
          _field(_driverPhoneCtrl, 'Driver Phone', Icons.call_outlined,
              keyboardType: TextInputType.phone, locked: true),
          const SizedBox(height: 14),
          _field(_driverLicenseCtrl, 'Driving License Number',
              Icons.badge_outlined),
          const SizedBox(height: 14),
          _field(_equipmentCtrl, 'Onboard equipment (comma separated)',
              Icons.medical_services_outlined,
              maxLines: 2, required: false),
        ];
      case AppRole.caregiver:
        return [
          _field(_nameCtrl, 'Full Name', Icons.person_outline),
          const SizedBox(height: 14),
          _field(_phoneCtrl, 'Contact Phone', Icons.call_outlined,
              keyboardType: TextInputType.phone, locked: true),
          const SizedBox(height: 14),
          _field(_emailCtrl, 'Email Address', Icons.mail_outline_rounded,
              keyboardType: TextInputType.emailAddress, required: false),
          const SizedBox(height: 14),
          const Text('Gender', style: AppTextStyles.h4),
          const SizedBox(height: 10),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: ['Female', 'Male'].map((g) => FilterChip(
                  label: Text(g),
                  selected: _caregiverGender == g,
                  onSelected: (_) => setState(() => _caregiverGender = g),
                  selectedColor: AppColors.primary.withValues(alpha: 0.14),
                  checkmarkColor: AppColors.primary,
                )).toList(),
          ),
          const SizedBox(height: 14),
          _addressPickerField('Service Area (city you serve)'),
          const SizedBox(height: 14),
          _field(_certificationsCtrl, 'Certifications (comma separated)',
              Icons.workspace_premium_outlined,
              maxLines: 2, required: false),
          const SizedBox(height: 14),
          _field(_specialtiesCtrl, 'Specialties (comma separated)',
              Icons.volunteer_activism_outlined,
              maxLines: 2, required: false),
          const SizedBox(height: 14),
          _field(_hourlyRateCtrl, 'Hourly Rate (₹)',
              Icons.currency_rupee_rounded,
              keyboardType: TextInputType.number),
          const SizedBox(height: 14),
          _field(_experienceCtrl, 'Years of Experience',
              Icons.timeline_rounded,
              keyboardType: TextInputType.number),
        ];
      case AppRole.careAssistant:
        return [
          _field(_nameCtrl, 'Full Name', Icons.person_outline),
          const SizedBox(height: 14),
          _field(_phoneCtrl, 'Contact Phone', Icons.call_outlined,
              keyboardType: TextInputType.phone, locked: true),
          const SizedBox(height: 14),
          _field(_emailCtrl, 'Email Address', Icons.mail_outline_rounded,
              keyboardType: TextInputType.emailAddress, required: false),
          const SizedBox(height: 14),
          const Text('Gender', style: AppTextStyles.h4),
          const SizedBox(height: 10),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: ['Female', 'Male'].map((g) => FilterChip(
                  label: Text(g),
                  selected: _caregiverGender == g,
                  onSelected: (_) => setState(() => _caregiverGender = g),
                  selectedColor: AppColors.primary.withValues(alpha: 0.14),
                  checkmarkColor: AppColors.primary,
                )).toList(),
          ),
          const SizedBox(height: 14),
          _addressPickerField('Service Area (city you serve)'),
          const SizedBox(height: 14),
          const Text('Are you a freelancer or from an organisation?',
              style: AppTextStyles.h4),
          const SizedBox(height: 10),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [('Freelancer', false), ('Organisation', true)]
                .map((o) => ChoiceChip(
                      label: Text(o.$1),
                      selected: _careAssistantInOrg == o.$2,
                      onSelected: (_) =>
                          setState(() => _careAssistantInOrg = o.$2),
                      selectedColor: AppColors.primary.withValues(alpha: 0.14),
                    ))
                .toList(),
          ),
          if (_careAssistantInOrg) ...[
            const SizedBox(height: 14),
            _field(_orgNameCtrl, 'Organisation Name', Icons.business_rounded),
            const SizedBox(height: 14),
            _field(_orgAddressCtrl, 'Organisation Address',
                Icons.location_city_rounded,
                maxLines: 2),
            const SizedBox(height: 14),
            _field(_orgPhoneCtrl, 'Organisation Contact No.',
                Icons.call_outlined,
                keyboardType: TextInputType.phone),
          ],
          const SizedBox(height: 14),
          _field(_specialtiesCtrl, 'Services you offer (e.g. Hospital escort, Report collection)',
              Icons.support_agent_rounded,
              maxLines: 2, required: false),
          const SizedBox(height: 14),
          _field(_bioCtrl, 'About you (shown to patients)', Icons.notes_rounded,
              maxLines: 3, required: false),
          const SizedBox(height: 14),
          _field(_experienceCtrl, 'Years of Experience', Icons.timeline_rounded,
              keyboardType: TextInputType.number),
          const SizedBox(height: 20),
          const Text('Your rates (₹)', style: AppTextStyles.h4),
          const SizedBox(height: 10),
          _field(_hourlyRateCtrl, 'Hourly rate', Icons.currency_rupee_rounded,
              keyboardType: TextInputType.number),
          const SizedBox(height: 14),
          _field(_rateHalfDayCtrl, 'Half-day rate (leave blank = 4 × hourly)',
              Icons.currency_rupee_rounded,
              keyboardType: TextInputType.number, required: false),
          const SizedBox(height: 14),
          _field(_rateFullDayCtrl, 'Full-day rate (leave blank = 8 × hourly)',
              Icons.currency_rupee_rounded,
              keyboardType: TextInputType.number, required: false),
          const SizedBox(height: 14),
          _field(_rateMultiDayCtrl, 'Multi-day rate per day (leave blank = 8 × hourly)',
              Icons.currency_rupee_rounded,
              keyboardType: TextInputType.number, required: false),
          const SizedBox(height: 20),
          const Text('Languages spoken', style: AppTextStyles.h4),
          const SizedBox(height: 10),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: _allLanguages.map((lang) => FilterChip(
              label: Text(lang),
              selected: _selectedLanguages.contains(lang),
              onSelected: (sel) => setState(() {
                if (sel) {
                  _selectedLanguages.add(lang);
                } else if (_selectedLanguages.length > 1) {
                  _selectedLanguages.remove(lang);
                }
              }),
              selectedColor: AppColors.primary.withValues(alpha: 0.14),
              checkmarkColor: AppColors.primary,
            )).toList(),
          ),
        ];
      case AppRole.hospital:
        return [
          _field(_nameCtrl, 'Hospital Name', Icons.local_hospital_outlined),
          const SizedBox(height: 14),
          _field(_phoneCtrl, 'Contact Phone', Icons.call_outlined,
              keyboardType: TextInputType.phone, locked: true),
          const SizedBox(height: 14),
          _addressPickerField('Hospital Address', typeable: true),
          const SizedBox(height: 14),
          Container(
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(
              color: AppColors.primary.withValues(alpha: 0.06),
              borderRadius: BorderRadius.circular(10),
            ),
            child: Text(
              'Our team will confirm this hospital before approving your '
              'account.',
              style: AppTextStyles.caption,
            ),
          ),
        ];
      case AppRole.physiotherapist:
        return [
          _field(_nameCtrl, 'Full Name', Icons.person_outline),
          const SizedBox(height: 14),
          _field(_phoneCtrl, 'Contact Phone', Icons.call_outlined,
              keyboardType: TextInputType.phone, locked: true),
          const SizedBox(height: 14),
          _field(_emailCtrl, 'Email Address', Icons.mail_outline_rounded,
              keyboardType: TextInputType.emailAddress, required: false),
          const SizedBox(height: 14),
          _field(_certificationsCtrl, 'Certifications (comma separated)',
              Icons.workspace_premium_outlined,
              maxLines: 2, required: false),
          const SizedBox(height: 14),
          _field(_specialtiesCtrl, 'Specialties (comma separated)',
              Icons.accessibility_new_outlined,
              maxLines: 2, required: false),
          const SizedBox(height: 22),
          const Text('Session Fees', style: AppTextStyles.h4),
          const SizedBox(height: 4),
          const Text(
            'Set a fee for each way you see patients. Online and home-visit '
            'are required; in-clinic is optional.',
            style: AppTextStyles.caption,
          ),
          const SizedBox(height: 10),
          _field(_onlineRateCtrl, 'Online Video Consultation Fee (₹)',
              Icons.videocam_outlined,
              keyboardType: TextInputType.number),
          const SizedBox(height: 14),
          _field(_homeRateCtrl, 'Home Visit Fee (₹)',
              Icons.home_outlined,
              keyboardType: TextInputType.number),
          const SizedBox(height: 6),
          LabeledSwitchTile(
            contentPadding: EdgeInsets.zero,
            value: _offersClinicVisit,
            onChanged: (v) => setState(() => _offersClinicVisit = v),
            title: Text('I also offer in-clinic appointments',
                style: AppTextStyles.labelLarge),
          ),
          if (_offersClinicVisit) ...[
            const SizedBox(height: 8),
            _field(_clinicRateCtrl, 'In-Clinic Appointment Fee (₹)',
                Icons.local_hospital_outlined,
                keyboardType: TextInputType.number),
          ],
          const SizedBox(height: 14),
          _field(_experienceCtrl, 'Years of Experience',
              Icons.timeline_rounded,
              keyboardType: TextInputType.number),
          const SizedBox(height: 14),
          _addressPickerField('Clinic / Home-visit Base Address'),
          const SizedBox(height: 22),
          const Text('Languages Spoken', style: AppTextStyles.h4),
          const SizedBox(height: 10),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: _allLanguages.map((lang) => FilterChip(
              label: Text(lang),
              selected: _selectedLanguages.contains(lang),
              onSelected: (v) => setState(() {
                if (v) {
                  _selectedLanguages.add(lang);
                } else if (_selectedLanguages.length > 1) {
                  _selectedLanguages.remove(lang);
                }
              }),
              selectedColor: AppColors.primary.withValues(alpha: 0.14),
              checkmarkColor: AppColors.primary,
              labelStyle: AppTextStyles.labelMedium.copyWith(
                color: _selectedLanguages.contains(lang) ? AppColors.primary : AppColors.textSecondary,
              ),
            )).toList(),
          ),
        ];
      case AppRole.counsellor:
        return [
          _field(_nameCtrl, 'Full Name', Icons.person_outline),
          const SizedBox(height: 14),
          _field(_certificationsCtrl, 'Certifications (comma separated)',
              Icons.workspace_premium_outlined,
              maxLines: 2, required: false),
          const SizedBox(height: 14),
          _field(_specialtiesCtrl, 'Specialties (comma separated)',
              Icons.psychology_outlined,
              maxLines: 2, required: false),
          const SizedBox(height: 14),
          _field(_hourlyRateCtrl, 'Session Rate (₹)',
              Icons.currency_rupee_rounded,
              keyboardType: TextInputType.number),
        ];
      case AppRole.nutritionist:
        return [
          _field(_nameCtrl, 'Full Name', Icons.person_outline),
          const SizedBox(height: 14),
          _field(_phoneCtrl, 'Contact Phone', Icons.call_outlined,
              keyboardType: TextInputType.phone, locked: true),
          const SizedBox(height: 14),
          _field(_emailCtrl, 'Email Address', Icons.mail_outline_rounded,
              keyboardType: TextInputType.emailAddress, required: false),
          const SizedBox(height: 14),
          _field(_certificationsCtrl, 'Qualifications (e.g. RD, MSc Nutrition)',
              Icons.workspace_premium_outlined,
              maxLines: 2, required: false),
          const SizedBox(height: 14),
          _field(_specialtiesCtrl, 'Specialization (e.g. Weight Management)',
              Icons.restaurant_menu_outlined,
              maxLines: 2, required: false),
          const SizedBox(height: 14),
          _field(_hourlyRateCtrl, 'Consultation Fee (₹)',
              Icons.currency_rupee_rounded,
              keyboardType: TextInputType.number),
          const SizedBox(height: 14),
          _field(_experienceCtrl, 'Years of Experience',
              Icons.timeline_rounded,
              keyboardType: TextInputType.number),
          const SizedBox(height: 14),
          _field(_cityCtrl, 'City', Icons.location_on_outlined),
          const SizedBox(height: 14),
          _field(_bioCtrl, 'Short Bio (shown to patients)',
              Icons.info_outline_rounded,
              maxLines: 3, required: false),
          const SizedBox(height: 22),
          const Text('Languages Spoken', style: AppTextStyles.h4),
          const SizedBox(height: 10),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: _allLanguages.map((lang) => FilterChip(
              label: Text(lang),
              selected: _selectedLanguages.contains(lang),
              onSelected: (v) => setState(() {
                if (v) {
                  _selectedLanguages.add(lang);
                } else if (_selectedLanguages.length > 1) {
                  _selectedLanguages.remove(lang);
                }
              }),
              selectedColor: AppColors.primary.withValues(alpha: 0.14),
              checkmarkColor: AppColors.primary,
              labelStyle: AppTextStyles.labelMedium.copyWith(
                color: _selectedLanguages.contains(lang) ? AppColors.primary : AppColors.textSecondary,
              ),
            )).toList(),
          ),
        ];
      case AppRole.doctor:
      case AppRole.admin:
        return const [];
    }
  }

  /// Verification-document upload fields for this role — same canonical
  /// `docType` set the admin panel and [PartnerDocumentsSection] use
  /// elsewhere. Returns nothing for roles with no doc requirement defined
  /// (`PartnerDocumentType.forRole` returns an empty list for those).
  List<Widget> _documentFieldsForRole() {
    final types = PartnerDocumentType.forRole(_role.documentTypeKey);
    if (types.isEmpty) return const [];
    return [
      if (_staff != null) ...[
        const SizedBox(height: 22),
        const Text('Staff Details', style: AppTextStyles.h4),
        const SizedBox(height: 4),
        const Text(
          'Enter these details here, then upload the matching documents below.',
          style: AppTextStyles.caption,
        ),
        const SizedBox(height: 12),
        StaffDetailsFields(controller: _staff),
      ],
      const SizedBox(height: 22),
      const Text('Verification Documents', style: AppTextStyles.h4),
      const SizedBox(height: 4),
      const Text(
        'Required for our team to verify your application. Documents marked optional can be skipped.',
        style: AppTextStyles.caption,
      ),
      const SizedBox(height: 10),
      for (final type in types) ...[
        _documentPickerField(type),
        const SizedBox(height: 12),
      ],
      ..._otherDocumentsFields(),
    ];
  }

  /// Optional "Other documents" block: up to 5 extra files, each with a
  /// short typed title. Never required, never blocks submission.
  List<Widget> _otherDocumentsFields() {
    final keys = _otherDocLabels.keys.toList()..sort();
    final atCap = keys.length >= PartnerDocumentType.maxOtherDocs;
    return [
      const SizedBox(height: 6),
      const OtherDocumentsHeading(),
      const SizedBox(height: 4),
      const Text(
        'If you have any other documents, you can add them here (up to 5). Optional.',
        style: AppTextStyles.caption,
      ),
      const SizedBox(height: 10),
      for (final k in keys) ...[
        Container(
          padding: const EdgeInsets.all(12),
          decoration: BoxDecoration(
            color: AppColors.surfaceVariant,
            borderRadius: BorderRadius.circular(14),
            border: Border.all(color: AppColors.border),
          ),
          child: Row(
            children: [
              const Icon(Icons.check_circle_rounded,
                  color: AppColors.success, size: 18),
              const SizedBox(width: 10),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(_otherDocLabels[k] ?? '',
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: AppTextStyles.labelLarge),
                    Text(
                      (_pickedDocs[k]?.path ?? '')
                          .split(Platform.pathSeparator)
                          .last,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: AppTextStyles.caption,
                    ),
                  ],
                ),
              ),
              IconButton(
                tooltip: 'Remove',
                icon: const Icon(Icons.close_rounded, size: 20),
                onPressed: () => setState(() {
                  _otherDocLabels.remove(k);
                  _pickedDocs.remove(k);
                }),
              ),
            ],
          ),
        ),
        const SizedBox(height: 10),
      ],
      SizedBox(
        width: double.infinity,
        child: OutlinedButton.icon(
          onPressed: atCap ? null : _addOtherDocument,
          icon: const Icon(Icons.add_rounded),
          label: Text(atCap
              ? 'Maximum ${PartnerDocumentType.maxOtherDocs} documents added'
              : 'Add another document'),
        ),
      ),
      const SizedBox(height: 12),
    ];
  }

  Future<void> _addOtherDocument() async {
    final key = PartnerDocumentType.nextFreeOtherDocKey(_otherDocLabels.keys);
    final uid = DoctorAuthService.currentUid;
    if (key == null || uid == null) return;
    final title = await askOtherDocumentTitle(context);
    if (title == null || !mounted) return;
    final file = await pickOtherDocumentFile(
        context, PartnerDocumentService(_role.documentRoleKey, uid), title);
    if (file == null || !mounted) return;
    setState(() {
      _otherDocLabels[key] = title;
      _pickedDocs[key] = file;
    });
  }

  Future<void> _pickDocument(PartnerDocumentType type) async {
    final uid = DoctorAuthService.currentUid;
    if (uid == null) return;
    final service = PartnerDocumentService(_role.documentRoleKey, uid);

    final source = await showModalBottomSheet<String>(
      context: context,
      builder: (sheetContext) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 16, 16, 4),
              child: Text(type.label, style: AppTextStyles.labelLarge),
            ),
            ListTile(
              leading: const Icon(Icons.camera_alt_rounded),
              title: const Text('Take a Photo'),
              onTap: () => Navigator.pop(sheetContext, 'camera'),
            ),
            ListTile(
              leading: const Icon(Icons.photo_library_rounded),
              title: const Text('Choose from Gallery'),
              onTap: () => Navigator.pop(sheetContext, 'gallery'),
            ),
            ListTile(
              leading: const Icon(Icons.picture_as_pdf_rounded),
              title: const Text('Upload a PDF'),
              onTap: () => Navigator.pop(sheetContext, 'pdf'),
            ),
          ],
        ),
      ),
    );
    if (source == null) return;

    final file = switch (source) {
      'camera' => await service.pickImage(source: ImageSource.camera),
      'gallery' => await service.pickImage(source: ImageSource.gallery),
      _ => await service.pickPdf(),
    };
    if (file == null || !mounted) return;
    setState(() => _pickedDocs[type.key] = file);
  }

  Widget _documentPickerField(PartnerDocumentType type) {
    return FormField<File?>(
      initialValue: _pickedDocs[type.key],
      validator: (_) =>
          (!type.optional && _pickedDocs[type.key] == null)
              ? '${type.label} is required'
              : null,
      builder: (state) {
        final file = _pickedDocs[type.key];
        return Container(
          padding: const EdgeInsets.all(12),
          decoration: BoxDecoration(
            color: AppColors.surfaceVariant,
            borderRadius: BorderRadius.circular(14),
            border: Border.all(
              color: state.hasError ? AppColors.error : AppColors.border,
            ),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Expanded(
                    child: Text(
                        type.optional ? '${type.label} (optional)' : type.label,
                        style: AppTextStyles.labelLarge),
                  ),
                  if (file != null)
                    const Icon(Icons.check_circle_rounded,
                        color: AppColors.success, size: 18),
                ],
              ),
              const SizedBox(height: 10),
              if (file == null)
                InkWell(
                  onTap: () async {
                    await _pickDocument(type);
                    state.didChange(_pickedDocs[type.key]);
                    state.validate();
                  },
                  borderRadius: BorderRadius.circular(12),
                  child: Container(
                    width: double.infinity,
                    padding:
                        const EdgeInsets.symmetric(vertical: 18, horizontal: 12),
                    decoration: BoxDecoration(
                      borderRadius: BorderRadius.circular(12),
                      border: Border.all(color: AppColors.border),
                    ),
                    child: const Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Icon(Icons.cloud_upload_outlined,
                            color: AppColors.primary, size: 26),
                        SizedBox(height: 6),
                        Text('Tap to upload', style: AppTextStyles.labelMedium),
                        SizedBox(height: 2),
                        Text('Photo or PDF · max 20 MB',
                            style: AppTextStyles.caption,
                            textAlign: TextAlign.center),
                      ],
                    ),
                  ),
                )
              else
                Row(
                  children: [
                    Container(
                      width: 40,
                      height: 40,
                      decoration: BoxDecoration(
                        color: AppColors.primarySoft,
                        borderRadius: BorderRadius.circular(10),
                      ),
                      child: Icon(
                        file.path.toLowerCase().endsWith('.pdf')
                            ? Icons.picture_as_pdf_rounded
                            : Icons.image_rounded,
                        color: AppColors.primary,
                        size: 20,
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Text(
                        file.path.split(Platform.pathSeparator).last,
                        style: AppTextStyles.bodySmall,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                    TextButton(
                      onPressed: () {
                        setState(() => _pickedDocs[type.key] = null);
                        state.didChange(null);
                      },
                      child: const Text('Change'),
                    ),
                  ],
                ),
              if (state.hasError) ...[
                const SizedBox(height: 6),
                Text(
                  state.errorText!,
                  style: AppTextStyles.caption.copyWith(color: AppColors.error),
                ),
              ],
            ],
          ),
        );
      },
    );
  }

  Future<void> _openTerms() async {
    await PartnerLegalScreen.openTerms(context);
  }

  /// Mirrors `DoctorRegisterScreen`'s Declaration step — same card layout,
  /// generalised wording since this screen covers every non-Doctor role
  /// (Lab/Pharmacy/Ambulance/Caregiver/Physiotherapist/Counsellor/
  /// Nutritionist/Hospital) rather than one licensed profession. Gates
  /// [_submit] via [_declarationAccepted], enforced there, not just here.
  Widget _declarationCard() {
    return Container(
      padding: const EdgeInsets.all(18),
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: AppColors.border),
        boxShadow: [BoxShadow(color: Colors.black.withValues(alpha: 0.04), blurRadius: 8, offset: const Offset(0, 2))],
      ),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          Container(
            padding: const EdgeInsets.all(8),
            decoration: BoxDecoration(color: AppColors.primary.withValues(alpha: 0.1), borderRadius: BorderRadius.circular(10)),
            child: const Icon(Icons.gavel_rounded, color: AppColors.primary, size: 20),
          ),
          const SizedBox(width: 10),
          const Text('Declaration', style: AppTextStyles.h4),
        ]),
        const SizedBox(height: 16),
        const _PartnerDeclText(
          'I, the undersigned, hereby declare that:\n\n'
          '1. I wish to register with MedNU as a service partner on this platform.\n\n'
          '2. All the information and documents submitted by me are true, correct, and authentic to the best of my knowledge.\n\n'
          '3. I hold any licence, registration, or certification required by law to offer the services I have listed.\n\n'
          '4. I will maintain professional standards and comply with all applicable laws while providing services through MedNU.\n\n'
          '5. I understand that providing false information may result in immediate termination of my account and may attract legal consequences.\n\n'
          '6. I consent to MedNU verifying my submitted documents and credentials.',
        ),
        const SizedBox(height: 16),
        InkWell(
          onTap: () => setState(() => _declarationAccepted = !_declarationAccepted),
          borderRadius: BorderRadius.circular(8),
          child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            AnimatedContainer(
              duration: const Duration(milliseconds: 200),
              width: 22,
              height: 22,
              decoration: BoxDecoration(
                color: _declarationAccepted ? AppColors.primary : Colors.white,
                borderRadius: BorderRadius.circular(6),
                border: Border.all(
                  color: _declarationAccepted ? AppColors.primary : AppColors.border,
                  width: 2,
                ),
              ),
              child: _declarationAccepted
                  ? const Icon(Icons.check_rounded, color: Colors.white, size: 14)
                  : null,
            ),
            const SizedBox(width: 10),
            const Expanded(
              child: Text(
                'I confirm that I wish to register with MedNU as a service partner and all the above statements are true.',
                style: TextStyle(fontFamily: 'Inter', fontSize: 13, height: 1.5),
              ),
            ),
          ]),
        ),
      ]),
    );
  }

  /// Gates [_submit] — enforced there via [_termsAccepted], not just
  /// visually here. Every non-Doctor role funnels through this one screen,
  /// so a single checkbox covers Lab/Pharmacy/Ambulance/Caregiver/
  /// Physiotherapist/Nutritionist/Hospital at once.
  Widget _termsCheckbox() {
    return Container(
      padding: const EdgeInsets.all(18),
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: AppColors.border),
      ),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          Container(
            padding: const EdgeInsets.all(8),
            decoration: BoxDecoration(color: AppColors.secondary.withValues(alpha: 0.1), borderRadius: BorderRadius.circular(10)),
            child: const Icon(Icons.description_rounded, color: AppColors.secondary, size: 20),
          ),
          const SizedBox(width: 10),
          const Text('Terms & Conditions', style: AppTextStyles.h4),
        ]),
        const SizedBox(height: 14),
        Container(
          height: 140,
          padding: const EdgeInsets.all(12),
          decoration: BoxDecoration(
            color: AppColors.background,
            borderRadius: BorderRadius.circular(10),
            border: Border.all(color: AppColors.divider),
          ),
          child: const SingleChildScrollView(
            child: _PartnerDeclText(
              'By registering on the MedNU Service platform, you agree to:\n\n'
              '• Provide accurate and up-to-date service details to patients.\n\n'
              '• Maintain confidentiality of patient information and comply with applicable privacy laws.\n\n'
              '• Not misuse the platform for non-service solicitation or advertising.\n\n'
              '• Allow MedNU to display your profile, ratings, and reviews to patients.\n\n'
              '• Respond to bookings and requests in a timely and professional manner.\n\n'
              '• Comply with all applicable regulations and licensing requirements for your service category.\n\n'
              '• Allow MedNU to collect a platform service fee per transaction as per the agreed rate.\n\n'
              '• Accept that MedNU may suspend or terminate your account for violations of these terms.',
            ),
          ),
        ),
        const SizedBox(height: 14),
        InkWell(
          onTap: () => setState(() => _termsAccepted = !_termsAccepted),
          borderRadius: BorderRadius.circular(8),
          child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            AnimatedContainer(
              duration: const Duration(milliseconds: 200),
              width: 22,
              height: 22,
              decoration: BoxDecoration(
                color: _termsAccepted ? AppColors.secondary : Colors.white,
                borderRadius: BorderRadius.circular(6),
                border: Border.all(
                  color: _termsAccepted ? AppColors.secondary : AppColors.border,
                  width: 2,
                ),
              ),
              child: _termsAccepted
                  ? const Icon(Icons.check_rounded, color: Colors.white, size: 14)
                  : null,
            ),
            const SizedBox(width: 10),
            Expanded(
              child: RichText(
                text: TextSpan(
                  style: AppTextStyles.bodySmall.copyWith(color: AppColors.textPrimary),
                  children: [
                    const TextSpan(text: 'I have read and agree to the '),
                    TextSpan(
                      text: 'MedNU Terms & Conditions',
                      style: const TextStyle(color: AppColors.primary, fontWeight: FontWeight.w700),
                      recognizer: TapGestureRecognizer()..onTap = _openTerms,
                    ),
                    const TextSpan(text: ' and Privacy Policy for registering as a MedNU partner.'),
                  ],
                ),
              ),
            ),
          ]),
        ),
      ]),
    );
  }

  Widget _field(
    TextEditingController ctrl,
    String label,
    IconData icon, {
    int maxLines = 1,
    TextInputType? keyboardType,
    bool required = true,
    bool locked = false,
  }) {
    return TextFormField(
      controller: ctrl,
      // maxLines 2 fields (certifications, specialties, services) start as a
      // normal one-line box with the label/icon centred, and only grow when
      // the text wraps — a fixed two-line box left the label floating
      // off-centre. Taller fields (e.g. About you) keep their fixed height.
      minLines: maxLines > 2 ? maxLines : 1,
      maxLines: maxLines,
      keyboardType: keyboardType,
      readOnly: locked,
      enabled: !locked,
      validator: (v) {
        final text = v?.trim() ?? '';
        if (text.isEmpty) return required ? 'Required' : null;
        if (keyboardType == TextInputType.emailAddress) {
          return Validators.email(text);
        }
        if (keyboardType == TextInputType.number) {
          // Fees and experience are saved via `num.tryParse(...) ?? 0`, so
          // anything unparsable would silently become 0 without this.
          final n = num.tryParse(text);
          if (n == null || n < 0) return 'Enter a valid number';
          if (label.contains('₹') && n <= 0) return 'Enter an amount greater than 0';
        }
        return null;
      },
      decoration: InputDecoration(
        labelText: label,
        prefixIcon: Icon(icon, color: AppColors.textSecondary),
        // A phone number typed here would be an arbitrary, unverified
        // string that could collide with another account's number — the
        // OTP-verified number on this Firebase Auth session is the only
        // one Firestore rules and the rest of this app ever treat as this
        // account's real phone, so this field mirrors it read-only rather
        // than accepting free text.
        suffixIcon: locked
            ? const Icon(Icons.verified_rounded, color: AppColors.success, size: 18)
            : null,
        helperText: locked ? 'Verified via OTP — cannot be changed' : null,
      ),
    );
  }

  /// Opens the map picker and applies the result to [_addressCtrl] plus the
  /// coordinates persisted alongside it — replaces free-text address entry
  /// so the stored address always matches a real map location rather than
  /// whatever a partner happened to type.
  Future<void> _pickAddress() async {
    final result = await Navigator.of(context).push<PreciseAddress>(
      MaterialPageRoute(
        builder: (_) => MapLocationPickerScreen(
          initialLat: _addressLat,
          initialLng: _addressLng,
        ),
      ),
    );
    if (result == null) return;
    setState(() {
      _addressCtrl.text = result.formatted;
      _addressLat = result.lat;
      _addressLng = result.lng;
      _addressCity = result.city ?? '';
    });
  }

  Widget _addressPickerField(String label, {bool typeable = false}) {
    if (typeable) {
      // Address can be typed freely or filled from the map picker; typing
      // clears any previously picked coordinates so a stale pin isn't kept.
      return TextFormField(
        controller: _addressCtrl,
        minLines: 1,
        maxLines: 3,
        keyboardType: TextInputType.streetAddress,
        textCapitalization: TextCapitalization.words,
        onChanged: (_) {
          _addressLat = null;
          _addressLng = null;
        },
        validator: (v) =>
            (v == null || v.trim().isEmpty) ? 'Enter or pick the hospital address' : null,
        decoration: InputDecoration(
          labelText: label,
          prefixIcon: const Icon(Icons.location_on_outlined, color: AppColors.textSecondary),
          suffixIcon: IconButton(
            tooltip: 'Pick on map',
            icon: const Icon(Icons.map_outlined, color: AppColors.primary),
            onPressed: () async {
              await _pickAddress();
              if (mounted) _formKey.currentState?.validate();
            },
          ),
          helperText: 'Type the address, or tap the map icon to pick it',
        ),
      );
    }
    return FormField<String>(
      initialValue: _addressCtrl.text,
      validator: (_) =>
          _addressCtrl.text.trim().isEmpty ? 'Select a location on the map' : null,
      builder: (state) {
        return InkWell(
          onTap: () async {
            await _pickAddress();
            state.didChange(_addressCtrl.text);
            state.validate();
          },
          borderRadius: BorderRadius.circular(8),
          child: InputDecorator(
            decoration: InputDecoration(
              labelText: label,
              prefixIcon: const Icon(Icons.location_on_outlined, color: AppColors.textSecondary),
              suffixIcon: const Icon(Icons.map_outlined, color: AppColors.primary),
              errorText: state.errorText,
              helperText: 'Tap to pick your exact location on the map',
            ),
            child: Text(
              _addressCtrl.text.isEmpty ? 'Select on map' : _addressCtrl.text,
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(
                color: _addressCtrl.text.isEmpty ? AppColors.textHint : AppColors.textPrimary,
              ),
            ),
          ),
        );
      },
    );
  }
}

/// Same look as `DoctorRegisterScreen`'s private `_DeclText` — kept as its
/// own copy here rather than shared, since both are file-private widgets
/// with no third caller to justify hoisting into shared_core.
class _PartnerDeclText extends StatelessWidget {
  final String text;
  const _PartnerDeclText(this.text);

  @override
  Widget build(BuildContext context) => Text(
        text,
        style: const TextStyle(
          fontFamily: 'Inter',
          fontSize: 12.5,
          height: 1.6,
          color: AppColors.textSecondary,
        ),
      );
}
