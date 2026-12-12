import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:cached_network_image/cached_network_image.dart';
import 'package:intl/intl.dart';
import '../../../core/constants/app_colors.dart';
import '../../../core/constants/app_text_styles.dart';
import '../../../core/router/app_router.dart';
import '../../auth/providers/auth_provider.dart';
import '../../profile/screens/family_management_screen.dart';
import '../../health/providers/water_tracker_provider.dart';
import '../../banners/data/banner_model.dart';
import '../../banners/providers/banner_provider.dart';
import '../../education/services/health_article_service.dart';

// ═══════════════════════════════════════════════════════════
// DoctorConsultBanner — auto-scrolling hero carousel.
// Slide 0 is the fixed "Consult Top Doctors" card — the whole card
// navigates, not just the Quick Connect pill. Any further slides are
// admin-posted ads from the `banners` collection (managed in the admin
// dashboard's Banners tab) and are display-only — tapping them does
// nothing, so the carousel can't be mistaken for a row of buttons.
// ═══════════════════════════════════════════════════════════
const double _heroCardHeight = 192;
const _heroCardRadius = BorderRadius.only(
  bottomLeft: Radius.circular(28),
  bottomRight: Radius.circular(28),
);

class DoctorConsultBanner extends ConsumerStatefulWidget {
  const DoctorConsultBanner({super.key});

  @override
  ConsumerState<DoctorConsultBanner> createState() =>
      _DoctorConsultBannerState();
}

class _DoctorConsultBannerState extends ConsumerState<DoctorConsultBanner> {
  // Large fixed virtual page count so auto-scroll can always move forward
  // by one page (PageController.animateToPage(current + 1)) and let
  // itemBuilder's `i % slideCount` wrap the content — a true circular loop
  // instead of reverse-animating back across every slide on last → first.
  // Same technique already used by ServiceGrid below.
  static const int _virtualCount = 100000;

  late final PageController _controller;
  Timer? _autoScrollTimer;
  int _slideCount = 1;
  int _currentPage = 0;

  int _centeredVirtualPage(int slideCount, int realIndex) =>
      (_virtualCount ~/ 2 ~/ slideCount) * slideCount + realIndex;

  @override
  void initState() {
    super.initState();
    _controller =
        PageController(initialPage: _centeredVirtualPage(_slideCount, 0));
  }

  void _restartAutoScroll() {
    _autoScrollTimer?.cancel();
    if (_slideCount <= 1) return;
    _autoScrollTimer = Timer.periodic(const Duration(seconds: 4), (_) {
      if (!_controller.hasClients) return;
      final current = _controller.page?.round() ?? 0;
      _controller.animateToPage(
        current + 1,
        duration: const Duration(milliseconds: 500),
        curve: Curves.easeInOutCubic,
      );
    });
  }

  @override
  void dispose() {
    _autoScrollTimer?.cancel();
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final adsAsync = ref.watch(activeBannersProvider);
    ref.listen<AsyncValue<List<BannerModel>>>(activeBannersProvider, (_, next) {
      final count = 1 + (next.valueOrNull?.length ?? 0);
      if (count != _slideCount) {
        final target = _centeredVirtualPage(count, _currentPage % count);
        setState(() => _slideCount = count);
        if (_controller.hasClients) _controller.jumpToPage(target);
        _restartAutoScroll();
      }
    });
    final ads = adsAsync.valueOrNull ?? const <BannerModel>[];
    final slideCount = 1 + ads.length;

    return Column(
      children: [
        SizedBox(
          height: _heroCardHeight,
          child: PageView.builder(
            controller: _controller,
            itemCount: _virtualCount,
            onPageChanged: (i) =>
                setState(() => _currentPage = i % slideCount),
            itemBuilder: (_, i) {
              final real = i % slideCount;
              return real == 0
                  ? const _HeroConsultSlide()
                  : _AdSlide(ad: ads[real - 1]);
            },
          ),
        ),
        if (slideCount > 1) ...[
          const SizedBox(height: 10),
          Row(
            mainAxisAlignment: MainAxisAlignment.center,
            children: List.generate(slideCount, (i) {
              final active = _currentPage == i;
              return AnimatedContainer(
                duration: const Duration(milliseconds: 200),
                margin: const EdgeInsets.symmetric(horizontal: 3),
                width: active ? 18 : 5,
                height: 5,
                decoration: BoxDecoration(
                  color: active
                      ? AppColors.primary
                      : AppColors.primary.withValues(alpha: 0.2),
                  borderRadius: BorderRadius.circular(3),
                ),
              );
            }),
          ),
        ],
      ],
    );
  }
}

class _HeroConsultSlide extends StatelessWidget {
  const _HeroConsultSlide();

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: () => context.push(AppRoutes.consultation),
      child: Container(
        width: double.infinity,
        height: _heroCardHeight,
        decoration: BoxDecoration(
          borderRadius: _heroCardRadius,
          gradient: AppColors.heroBannerGradient,
          boxShadow: [
            BoxShadow(
              color: AppColors.primary.withValues(alpha: 0.38),
              blurRadius: 24,
              offset: const Offset(0, 10),
            ),
          ],
        ),
        child: ClipRRect(
          borderRadius: _heroCardRadius,
          child: Stack(
            children: [
              // Large soft glow behind the doctor
              Positioned(
                right: -18,
                top: -25,
                child: Container(
                  width: 150,
                  height: 150,
                  decoration: BoxDecoration(
                    color: Colors.white.withValues(alpha: 0.10),
                    shape: BoxShape.circle,
                  ),
                ),
              ),
              Positioned(
                right: 75,
                bottom: -35,
                child: Container(
                  width: 80,
                  height: 80,
                  decoration: BoxDecoration(
                    color: Colors.white.withValues(alpha: 0.05),
                    shape: BoxShape.circle,
                  ),
                ),
              ),
              // Tiny dotted decoration, top-left
              const Positioned(left: 20, top: 18, child: _DotGrid()),
              // Doctor cutout illustration, fully contained within the card
              Positioned(
                right: 4,
                top: 0,
                bottom: 0,
                width: 138,
                child: Image.asset(
                  'assets/images/avatar.png',
                  fit: BoxFit.contain,
                  alignment: Alignment.bottomCenter,
                ),
              ),
              // Soft wave that lets the doctor emerge instead of a hard PNG crop line
              Positioned(
                left: 0,
                right: 0,
                bottom: 0,
                height: 46,
                child: ClipPath(
                  clipper: _WaveClipper(),
                  child: Container(color: Theme.of(context).colorScheme.surface),
                ),
              ),
              // Text content on the left
              Padding(
                padding: const EdgeInsets.fromLTRB(22, 0, 128, 22),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    const Text(
                      'Consult Top\nDoctors',
                      style: TextStyle(
                        fontFamily: 'Poppins',
                        fontSize: 21,
                        fontWeight: FontWeight.w800,
                        height: 1.12,
                        color: Colors.white,
                      ),
                    ),
                    const SizedBox(height: 6),
                    const Text(
                      'Video & chat with\nspecialists near you',
                      style: TextStyle(
                        fontFamily: 'Poppins',
                        fontSize: 11,
                        color: Colors.white70,
                        height: 1.4,
                      ),
                    ),
                    const SizedBox(height: 14),
                    // Visual only — the whole card (GestureDetector above) handles the tap.
                    Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 16,
                        vertical: 9,
                      ),
                      decoration: BoxDecoration(
                        color: Colors.white,
                        borderRadius: BorderRadius.circular(22),
                        boxShadow: [
                          BoxShadow(
                            color: Colors.black.withValues(alpha: 0.12),
                            blurRadius: 8,
                            offset: const Offset(0, 3),
                          ),
                        ],
                      ),
                      child: const Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Text(
                            'Quick Connect',
                            style: TextStyle(
                              fontFamily: 'Poppins',
                              fontSize: 11,
                              fontWeight: FontWeight.w700,
                              color: AppColors.primary,
                            ),
                          ),
                          SizedBox(width: 5),
                          Icon(
                            Icons.arrow_forward_rounded,
                            size: 12,
                            color: AppColors.primary,
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

// Admin-posted ad slide. Intentionally has no GestureDetector at all —
// unlike the hero slide, ad slides are display-only and never navigate.
class _AdSlide extends StatelessWidget {
  final BannerModel ad;
  const _AdSlide({required this.ad});

  @override
  Widget build(BuildContext context) {
    return Container(
      width: double.infinity,
      height: _heroCardHeight,
      decoration: BoxDecoration(
        borderRadius: _heroCardRadius,
        color: AppColors.primary.withValues(alpha: 0.08),
        boxShadow: [
          BoxShadow(
            color: Colors.black.withValues(alpha: 0.12),
            blurRadius: 20,
            offset: const Offset(0, 8),
          ),
        ],
      ),
      child: ClipRRect(
        borderRadius: _heroCardRadius,
        child: CachedNetworkImage(
          imageUrl: ad.imageUrl,
          width: double.infinity,
          height: _heroCardHeight,
          fit: BoxFit.cover,
          placeholder: (_, __) => Container(
            color: AppColors.primary.withValues(alpha: 0.08),
            child: const Center(
              child: SizedBox(
                width: 22,
                height: 22,
                child: CircularProgressIndicator(
                  strokeWidth: 2,
                  color: AppColors.primary,
                ),
              ),
            ),
          ),
          errorWidget: (_, __, ___) => Container(
            decoration: const BoxDecoration(
              gradient: AppColors.heroBannerGradient,
            ),
            child: const Center(
              child: Icon(Icons.image_rounded, color: Colors.white60, size: 40),
            ),
          ),
        ),
      ),
    );
  }
}

// Small dotted accent grid used as a decorative flourish on the banner.
class _DotGrid extends StatelessWidget {
  const _DotGrid();

  @override
  Widget build(BuildContext context) {
    return Column(
      children: List.generate(3, (row) {
        return Padding(
          padding: EdgeInsets.only(bottom: row == 2 ? 0 : 6),
          child: Row(
            children: List.generate(3, (col) {
              return Padding(
                padding: EdgeInsets.only(right: col == 2 ? 0 : 6),
                child: Container(
                  width: 3,
                  height: 3,
                  decoration: BoxDecoration(
                    color: Colors.white.withValues(alpha: 0.28),
                    shape: BoxShape.circle,
                  ),
                ),
              );
            }),
          ),
        );
      }),
    );
  }
}

// Flowing wave used to blend the doctor's cutout into the card's bottom
// edge instead of leaving a hard rectangular crop line.
class _WaveClipper extends CustomClipper<Path> {
  @override
  Path getClip(Size size) {
    return Path()
      ..moveTo(0, size.height * 0.65)
      ..cubicTo(
        size.width * 0.16,
        size.height * 0.25,
        size.width * 0.36,
        size.height * 0.95,
        size.width * 0.60,
        size.height * 0.55,
      )
      ..cubicTo(
        size.width * 0.78,
        size.height * 0.25,
        size.width * 0.90,
        size.height * 0.70,
        size.width,
        size.height * 0.40,
      )
      ..lineTo(size.width, size.height)
      ..lineTo(0, size.height)
      ..close();
  }

  @override
  bool shouldReclip(covariant CustomClipper<Path> oldClipper) => false;
}

// ═══════════════════════════════════════════════════════════
// AiDoctorCard
// ═══════════════════════════════════════════════════════════
class AiDoctorCard extends StatelessWidget {
  const AiDoctorCard({super.key});

  static const _questions = ['Headache?', 'Fever?', 'Skin rash?', 'Cough?'];

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTap: () => context.push(AppRoutes.careAssistant),
      child: Container(
        margin: const EdgeInsets.symmetric(horizontal: 20),
        padding: const EdgeInsets.fromLTRB(20, 18, 20, 18),
        decoration: BoxDecoration(
          gradient: const LinearGradient(
            colors: [Color(0xFF3F1B7C), Color(0xFF633058)],
            begin: Alignment.topLeft,
            end: Alignment.bottomRight,
          ),
          borderRadius: BorderRadius.circular(24),
          boxShadow: [
            BoxShadow(
              color: const Color(0xFF4527A0).withValues(alpha: 0.38),
              blurRadius: 24,
              offset: const Offset(0, 10),
            ),
          ],
        ),
        child: Stack(
          children: [
            Positioned(
              right: -18,
              top: -22,
              child: Container(
                width: 100,
                height: 100,
                decoration: BoxDecoration(
                  color: Colors.white.withValues(alpha: 0.07),
                  shape: BoxShape.circle,
                ),
              ),
            ),
            Positioned(
              right: 55,
              bottom: -28,
              child: Container(
                width: 70,
                height: 70,
                decoration: BoxDecoration(
                  color: Colors.white.withValues(alpha: 0.05),
                  shape: BoxShape.circle,
                ),
              ),
            ),
            Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Container(
                      width: 50,
                      height: 50,
                      decoration: BoxDecoration(
                        color: Colors.white.withValues(alpha: 0.18),
                        borderRadius: BorderRadius.circular(16),
                      ),
                      child: const Icon(
                        Icons.psychology_alt_rounded,
                        color: Colors.white,
                        size: 28,
                      ),
                    ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(
                            children: [
                              const Flexible(
                                child: Text(
                                  'AI Doctor',
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: TextStyle(
                                    fontFamily: 'Poppins',
                                    fontSize: 17,
                                    fontWeight: FontWeight.w800,
                                    color: Colors.white,
                                  ),
                                ),
                              ),
                              const SizedBox(width: 8),
                              Container(
                                padding: const EdgeInsets.symmetric(
                                  horizontal: 8,
                                  vertical: 3,
                                ),
                                decoration: BoxDecoration(
                                  color: Colors.white.withValues(alpha: 0.22),
                                  borderRadius: BorderRadius.circular(8),
                                ),
                                child: const Text(
                                  'BETA',
                                  style: TextStyle(
                                    fontFamily: 'Poppins',
                                    fontSize: 8,
                                    fontWeight: FontWeight.w800,
                                    color: Colors.white,
                                    letterSpacing: 1,
                                  ),
                                ),
                              ),
                            ],
                          ),
                          const Text(
                            'Available 24/7 · Instant answers',
                            style: TextStyle(
                              fontFamily: 'Poppins',
                              fontSize: 11,
                              color: Colors.white70,
                            ),
                          ),
                        ],
                      ),
                    ),
                    // Animated pulse dot
                    Container(
                      width: 10,
                      height: 10,
                      decoration: const BoxDecoration(
                        color: Color(0xFF69FF47),
                        shape: BoxShape.circle,
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 14),
                const Text(
                  'Describe your symptoms & get\nsmart health guidance instantly',
                  style: TextStyle(
                    fontFamily: 'Poppins',
                    fontSize: 12,
                    fontWeight: FontWeight.w500,
                    color: Colors.white,
                    height: 1.5,
                  ),
                ),
                const SizedBox(height: 12),
                Wrap(
                  spacing: 8,
                  runSpacing: 6,
                  children: _questions
                      .map(
                        (q) => Container(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 12,
                            vertical: 5,
                          ),
                          decoration: BoxDecoration(
                            color: Colors.white.withValues(alpha: 0.14),
                            borderRadius: BorderRadius.circular(20),
                            border: Border.all(
                              color: Colors.white.withValues(alpha: 0.3),
                            ),
                          ),
                          child: Text(
                            q,
                            style: const TextStyle(
                              fontFamily: 'Poppins',
                              fontSize: 11,
                              fontWeight: FontWeight.w600,
                              color: Colors.white,
                            ),
                          ),
                        ),
                      )
                      .toList(),
                ),
                const SizedBox(height: 16),
                Align(
                  alignment: Alignment.centerRight,
                  child: Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 20,
                      vertical: 10,
                    ),
                    decoration: BoxDecoration(
                      color: Colors.white,
                      borderRadius: BorderRadius.circular(22),
                      boxShadow: [
                        BoxShadow(
                          color: Colors.black.withValues(alpha: 0.14),
                          blurRadius: 8,
                          offset: const Offset(0, 3),
                        ),
                      ],
                    ),
                    child: const Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Icon(
                          Icons.auto_awesome_rounded,
                          size: 13,
                          color: Color(0xFF4527A0),
                        ),
                        SizedBox(width: 6),
                        Text(
                          'Ask AI Doctor',
                          style: TextStyle(
                            fontFamily: 'Poppins',
                            fontSize: 12,
                            fontWeight: FontWeight.w700,
                            color: Color(0xFF4527A0),
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

// ═══════════════════════════════════════════════════════════
// SpecialtiesSection
// ═══════════════════════════════════════════════════════════
class SpecialtiesSection extends StatelessWidget {
  const SpecialtiesSection({super.key});

  static const _specs = [
    _Spec('General', Icons.medical_services_rounded, Color(0xFF1565C0)),
    _Spec('Cardiology', Icons.favorite_rounded, Color(0xFFC62828), 'cardiology'),
    _Spec('Dermatology', Icons.face_rounded, Color(0xFFE65100), 'dermatology'),
    _Spec('Gynaecology', Icons.pregnant_woman_rounded, Color(0xFF522546)),
    _Spec('Paediatrics', Icons.child_care_rounded, Color(0xFF6A1B9A)),
    _Spec('ENT', Icons.hearing_rounded, Color(0xFF00695C), 'ent'),
    _Spec('Orthopaedics', Icons.accessibility_new_rounded, Color(0xFF283593), 'orthopaedics'),
    _Spec('Neurology', Icons.psychology_rounded, Color(0xFF3D1D36), 'neurology'),
    _Spec('Ophthalmology', Icons.visibility_rounded, Color(0xFF2E7D32)),
    _Spec('Psychiatry', Icons.self_improvement_rounded, Color(0xFF00838F), 'psychiatry'),
    _Spec('Endocrinology', Icons.science_rounded, Color(0xFF558B2F), 'endocrinology'),
    _Spec('Gastroenterology', Icons.monitor_heart_rounded, Color(0xFFE65100), 'gastroenterology'),
    _Spec('Nephrology', Icons.water_drop_rounded, Color(0xFF283593), 'nephrology'),
    _Spec('Urology', Icons.health_and_safety_rounded, Color(0xFF633058), 'urology'),
    _Spec('Pulmonology', Icons.air_rounded, Color(0xFF006064), 'pulmonology'),
    _Spec('General Surgery', Icons.cut_rounded, Color(0xFF4E342E), 'surgery'),
    _Spec('Dental', Icons.mood_rounded, Color(0xFF00838F), 'dental'),
    _Spec('Rheumatology', Icons.elderly_rounded, Color(0xFF827717), 'rheumatology'),
    _Spec('Oncology', Icons.biotech_rounded, Color(0xFFBF360C), 'oncology'),
  ];

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 20),
          child: Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              const Text('Specialties', style: AppTextStyles.h4),
              TextButton(
                onPressed: () => context.push(AppRoutes.doctors),
                child: const Text('See All'),
              ),
            ],
          ),
        ),
        const SizedBox(height: 8),
        SizedBox(
          height: 82,
          child: ListView.separated(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.symmetric(horizontal: 20),
            itemCount: _specs.length,
            separatorBuilder: (_, __) => const SizedBox(width: 14),
            itemBuilder: (_, i) =>
                SizedBox(width: 58, child: _SpecChip(spec: _specs[i])),
          ),
        ),
      ],
    );
  }
}

class _Spec {
  final String label;
  final IconData icon;
  final Color color;
  final String? asset;
  const _Spec(this.label, this.icon, this.color, [this.asset]);
}

class _SpecChip extends StatelessWidget {
  final _Spec spec;
  const _SpecChip({required this.spec});

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    return GestureDetector(
      onTap: () => context.push('${AppRoutes.doctors}?specialty=${spec.label}'),
      child: Column(
        mainAxisAlignment: MainAxisAlignment.start,
        children: [
          Container(
            width: 50,
            height: 50,
            decoration: BoxDecoration(
              color: isDark
                  ? spec.color.withValues(alpha: 0.15)
                  : spec.color.withValues(alpha: 0.10),
              borderRadius: BorderRadius.circular(16),
              border: Border.all(
                color: spec.color.withValues(alpha: isDark ? 0.35 : 0.20),
                width: 1,
              ),
              boxShadow: [
                BoxShadow(
                  color: spec.color.withValues(alpha: isDark ? 0.25 : 0.12),
                  blurRadius: isDark ? 14 : 8,
                  offset: const Offset(0, 3),
                ),
              ],
            ),
            child: spec.asset == null
                ? Icon(spec.icon, color: spec.color, size: 24)
                : Padding(
                    padding: const EdgeInsets.all(10),
                    child: Image.asset(
                      'assets/icons/specialities/${spec.asset}.png',
                      fit: BoxFit.contain,
                      cacheWidth: 96,
                      errorBuilder: (_, __, ___) =>
                          Icon(spec.icon, color: spec.color, size: 24),
                    ),
                  ),
          ),
          const SizedBox(height: 5),
          Text(
            spec.label,
            textAlign: TextAlign.center,
            maxLines: 2,
            overflow: TextOverflow.ellipsis,
            style: AppTextStyles.caption.copyWith(
              fontWeight: FontWeight.w600,
              fontSize: 9,
              color: Theme.of(
                context,
              ).colorScheme.onSurface.withValues(alpha: 0.75),
              height: 1.2,
            ),
          ),
        ],
      ),
    );
  }
}

// ═══════════════════════════════════════════════════════════
// FamilyRow
// ═══════════════════════════════════════════════════════════
class FamilyRow extends ConsumerWidget {
  const FamilyRow({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final authState = ref.watch(authProvider);
    final uid = authState.user?.uid ?? '';
    final userDocAsync = uid.isNotEmpty
        ? ref.watch(userDocProvider(uid))
        : const AsyncValue<Map<String, dynamic>?>.data(null);
    final membersAsync = uid.isNotEmpty
        ? ref.watch(familyMembersProvider(uid))
        : const AsyncValue<List<Map<String, dynamic>>>.data([]);

    final userName = userDocAsync.valueOrNull?['name'] as String? ?? '';
    final selfInitial = userName.isNotEmpty ? userName[0].toUpperCase() : 'Y';
    final members = membersAsync.valueOrNull ?? [];

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 20),
          child: Text(
            'MY FAMILY',
            style: AppTextStyles.labelSmall.copyWith(
              color: AppColors.primary,
              letterSpacing: 1.5,
            ),
          ),
        ),
        const SizedBox(height: 10),
        SizedBox(
          height: 88,
          child: ListView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.symmetric(horizontal: 20),
            children: [
              GestureDetector(
                onTap: () => context.push(AppRoutes.profile),
                child: _FamilyMemberTile(
                  member: _FamilyMember(
                    name: userName.isNotEmpty
                        ? userName.split(' ').first
                        : 'You',
                    initials: selfInitial,
                    isActive: true,
                  ),
                ),
              ),
              ...members.map((m) {
                final name = m['name'] as String? ?? '';
                final relation =
                    m['relation'] as String? ?? name.split(' ').first;
                final displayName = relation.isNotEmpty
                    ? relation
                    : name.split(' ').first;
                final initial = name.isNotEmpty ? name[0].toUpperCase() : '?';
                return GestureDetector(
                  onTap: () =>
                      context.push(AppRoutes.familyMemberDetail, extra: m),
                  child: _FamilyMemberTile(
                    member: _FamilyMember(name: displayName, initials: initial),
                  ),
                );
              }),
              // Add button
              GestureDetector(
                onTap: () {
                  final currentUid =
                      ref.read(authProvider).user?.uid ??
                      FirebaseAuth.instance.currentUser?.uid ??
                      '';
                  final minorCount = members.where((m) {
                    final age = m['age'];
                    return age is int && age > 0 && age < 18;
                  }).length;
                  final adultCount = members.where((m) {
                    final age = m['age'];
                    return age is int && age >= 18;
                  }).length;
                  showAddFamilyMemberSheet(
                    context,
                    ref,
                    currentUid,
                    currentMinorCount: minorCount,
                    currentAdultCount: adultCount,
                    currentTotalCount: members.length,
                  );
                },
                child: Container(
                  width: 60,
                  margin: const EdgeInsets.only(right: 12),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Container(
                        width: 54,
                        height: 54,
                        decoration: BoxDecoration(
                          shape: BoxShape.circle,
                          border: Border.all(
                            color: AppColors.primary,
                            width: 1.5,
                            strokeAlign: BorderSide.strokeAlignOutside,
                          ),
                          color: AppColors.primary.withValues(alpha: 0.06),
                        ),
                        child: const Icon(
                          Icons.add_rounded,
                          color: AppColors.primary,
                          size: 26,
                        ),
                      ),
                      const SizedBox(height: 7),
                      Text(
                        'Add',
                        style: AppTextStyles.caption.copyWith(
                          color: AppColors.primary,
                          fontWeight: FontWeight.w700,
                          fontSize: 11,
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ],
          ),
        ),
      ],
    );
  }
}

class _FamilyMember {
  final String name;
  final String initials;
  final bool isActive;
  const _FamilyMember({
    required this.name,
    required this.initials,
    this.isActive = false,
  });
}

class _FamilyMemberTile extends StatelessWidget {
  final _FamilyMember member;
  const _FamilyMemberTile({required this.member});

  @override
  Widget build(BuildContext context) {
    return Container(
      width: 64,
      margin: const EdgeInsets.only(right: 12),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Stack(
            clipBehavior: Clip.none,
            alignment: Alignment.center,
            children: [
              Container(
                width: 54,
                height: 54,
                decoration: BoxDecoration(
                  gradient: member.isActive
                      ? AppColors.primaryGradient
                      : const LinearGradient(
                          colors: [Color(0xFFE1BEE7), Color(0xFFF8BBD0)],
                        ),
                  shape: BoxShape.circle,
                  boxShadow: [
                    BoxShadow(
                      color:
                          (member.isActive
                                  ? AppColors.primary
                                  : const Color(0xFFAB47BC))
                              .withValues(alpha: 0.28),
                      blurRadius: 12,
                      offset: const Offset(0, 4),
                    ),
                  ],
                ),
                child: Center(
                  child: Text(
                    member.initials,
                    style: TextStyle(
                      fontFamily: 'Poppins',
                      fontSize: 20,
                      fontWeight: FontWeight.w700,
                      color: member.isActive ? Colors.white : AppColors.primary,
                    ),
                  ),
                ),
              ),
              // Active checkmark badge
              if (member.isActive)
                Positioned(
                  bottom: -1,
                  right: -2,
                  child: Container(
                    width: 18,
                    height: 18,
                    decoration: BoxDecoration(
                      color: const Color(0xFF2E7D32),
                      shape: BoxShape.circle,
                      border: Border.all(
                        color: Theme.of(context).colorScheme.surface,
                        width: 2,
                      ),
                    ),
                    child: const Icon(
                      Icons.check_rounded,
                      size: 10,
                      color: Colors.white,
                    ),
                  ),
                ),
            ],
          ),
          const SizedBox(height: 7),
          Text(
            member.isActive ? 'You' : member.name,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            textAlign: TextAlign.center,
            style: AppTextStyles.caption.copyWith(
              fontWeight: FontWeight.w600,
              fontSize: 11,
              color: member.isActive
                  ? AppColors.primary
                  : Theme.of(
                      context,
                    ).colorScheme.onSurface.withValues(alpha: 0.75),
            ),
          ),
        ],
      ),
    );
  }
}

// ═══════════════════════════════════════════════════════════
// NotificationStrip
// ═══════════════════════════════════════════════════════════
class NotificationStrip extends ConsumerStatefulWidget {
  const NotificationStrip({super.key});
  @override
  ConsumerState<NotificationStrip> createState() => _NotificationStripState();
}

class _NotificationStripState extends ConsumerState<NotificationStrip> {
  int _current = 0;

  static const _periodStrip = _Strip(
    icon: Icons.favorite_rounded,
    color: Color(0xFF522546),
    bg: Color(0xFFFCE4EC),
    title: 'Period Tracker 🌸',
    sub: 'Next cycle expected in 5 days',
    ctaLabel: 'View',
    route: '/health/period',
  );

  @override
  Widget build(BuildContext context) {
    final uid = ref.watch(authProvider).user?.uid ?? '';
    final userDoc = uid.isNotEmpty
        ? ref.watch(userDocProvider(uid))
        : const AsyncValue<Map<String, dynamic>?>.data(null);
    final isMale =
        (userDoc.valueOrNull?['gender'] as String? ?? '').toLowerCase() ==
        'male';
    final waterState = ref.watch(waterTrackerProvider);
    final waterCopy = _waterStripCopy(waterState);

    final strips = [
      _Strip(
        icon: Icons.water_drop_rounded,
        color: const Color(0xFF1565C0),
        bg: const Color(0xFFE3F2FD),
        title: waterCopy.title,
        sub: waterCopy.sub,
        ctaLabel: waterCopy.ctaLabel,
        useOnDone: waterCopy.useOnDone,
        route: '/health/water',
      ),
      if (!isMale) _periodStrip,
      const _Strip(
        icon: Icons.lightbulb_rounded,
        color: Color(0xFFF57F17),
        bg: Color(0xFFFFF8E1),
        title: 'Health Tip 💡',
        sub: 'Walk 10 mins after every meal',
        ctaLabel: 'Learn More',
        route: '/education',
      ),
    ];

    final safeIndex = _current.clamp(0, strips.length - 1);

    return GestureDetector(
      onHorizontalDragEnd: (d) {
        if (d.primaryVelocity! < 0) {
          setState(() {
            _current = (safeIndex + 1) % strips.length;
          });
        } else {
          setState(() {
            _current = (safeIndex - 1 + strips.length) % strips.length;
          });
        }
      },
      child: AnimatedSwitcher(
        duration: const Duration(milliseconds: 300),
        child: _StripTile(
          strip: strips[safeIndex],
          onDone: () async {
            final notifier = ref.read(waterTrackerProvider.notifier);
            await notifier.logWater();
            if (context.mounted) {
              ScaffoldMessenger.of(context).showSnackBar(
                SnackBar(
                  content: Text('💧 ${waterState.glassSizeMl} ml logged!'),
                  backgroundColor: const Color(0xFF1565C0),
                  behavior: SnackBarBehavior.floating,
                  duration: const Duration(seconds: 1),
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(12),
                  ),
                ),
              );
            }
          },
          key: ValueKey(safeIndex),
        ),
      ),
    );
  }
}

class _Strip {
  final IconData icon;
  final Color color;
  final Color bg;
  final String title;
  final String sub;
  final String ctaLabel;
  final String route;
  final bool useOnDone;
  const _Strip({
    required this.icon,
    required this.color,
    required this.bg,
    required this.title,
    required this.sub,
    required this.ctaLabel,
    required this.route,
    this.useOnDone = false,
  });
}

class _WaterStripCopy {
  final String title;
  final String sub;
  final String ctaLabel;
  final bool useOnDone;
  const _WaterStripCopy(this.title, this.sub, this.ctaLabel, this.useOnDone);
}

// Reflects the water tracker's real state instead of a static nag —
// once a glass is logged the banner should stop claiming water hasn't
// been had, and once the goal is met it should say so.
_WaterStripCopy _waterStripCopy(WaterTrackerState state) {
  if (state.goalReached) {
    return _WaterStripCopy(
      'Goal Reached! 💧',
      '${state.totalMl} ml logged today',
      'View',
      false,
    );
  }
  final lastLog = state.todayLogs.isEmpty
      ? null
      : state.todayLogs.last.loggedAt;
  final intervalHours = state.reminderIntervalHours > 0
      ? state.reminderIntervalHours
      : 2;
  final sinceLast = lastLog == null ? null : DateTime.now().difference(lastLog);
  if (sinceLast != null && sinceLast < Duration(hours: intervalHours)) {
    return _WaterStripCopy(
      'Staying hydrated! 💧',
      'Last logged ${_timeAgo(sinceLast)}',
      'Log More',
      true,
    );
  }
  return _WaterStripCopy(
    'Drink Water! 💧',
    'You haven\'t had water in $intervalHours hours',
    'Mark Done',
    true,
  );
}

String _timeAgo(Duration d) {
  if (d.inMinutes < 1) return 'just now';
  if (d.inMinutes < 60) return '${d.inMinutes} min ago';
  final h = d.inHours;
  final m = d.inMinutes % 60;
  return m == 0 ? '${h}h ago' : '${h}h ${m}m ago';
}

class _StripTile extends StatelessWidget {
  final _Strip strip;
  final VoidCallback onDone;
  const _StripTile({required this.strip, required this.onDone, super.key});

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    return GestureDetector(
      onTap: () => context.push(strip.route),
      child: Container(
        height: 76,
        margin: const EdgeInsets.symmetric(horizontal: 20),
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
        decoration: BoxDecoration(
          color: isDark ? strip.color.withValues(alpha: 0.12) : strip.bg,
          borderRadius: BorderRadius.circular(16),
          border: isDark
              ? Border.all(color: strip.color.withValues(alpha: 0.25), width: 1)
              : Border(left: BorderSide(color: strip.color, width: 4)),
          boxShadow: isDark
              ? [
                  BoxShadow(
                    color: strip.color.withValues(alpha: 0.12),
                    blurRadius: 16,
                    offset: const Offset(0, 4),
                  ),
                ]
              : null,
        ),
        child: Row(
          children: [
            Container(
              width: 40,
              height: 40,
              decoration: BoxDecoration(
                color: strip.color.withValues(alpha: 0.18),
                borderRadius: BorderRadius.circular(12),
              ),
              child: Icon(strip.icon, color: strip.color, size: 22),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                mainAxisAlignment: MainAxisAlignment.center,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    strip.title,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: AppTextStyles.labelLarge.copyWith(
                      color: strip.color,
                      fontSize: 13,
                    ),
                  ),
                  const SizedBox(height: 2),
                  Text(
                    strip.sub,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: AppTextStyles.bodySmall,
                  ),
                ],
              ),
            ),
            const SizedBox(width: 8),
            GestureDetector(
              onTap: () {
                if (strip.useOnDone) {
                  onDone();
                } else {
                  context.push(strip.route);
                }
              },
              child: AnimatedContainer(
                duration: const Duration(milliseconds: 200),
                padding: const EdgeInsets.symmetric(
                  horizontal: 10,
                  vertical: 6,
                ),
                decoration: BoxDecoration(
                  color: strip.color,
                  borderRadius: BorderRadius.circular(10),
                ),
                child: Text(
                  strip.ctaLabel,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(
                    fontFamily: 'Poppins',
                    fontSize: 10,
                    fontWeight: FontWeight.w700,
                    color: Colors.white,
                  ),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

// ═══════════════════════════════════════════════════════════
// ServiceGrid  (centered scale carousel — circular)
// ═══════════════════════════════════════════════════════════
class ServiceGrid extends StatefulWidget {
  const ServiceGrid({super.key});
  @override
  State<ServiceGrid> createState() => _ServiceGridState();
}

class _ServiceGridState extends State<ServiceGrid> {
  late final PageController _controller;
  double _currentPage = 0;

  static const int _virtualCount = 12000;

  static final _services = [
    const _Service(
      'Emergency',
      Icons.emergency_rounded,
      AppColors.emergencyGrad,
      AppRoutes.emergency,
      null,
      'Immediate 24/7 help for medical emergencies',
      'Call Now',
    ),
    const _Service(
      'Consultation',
      Icons.video_call_rounded,
      AppColors.consultGrad,
      AppRoutes.consultation,
      null,
      'Consult Our Top Specialists',
      'Book Now',
    ),
    const _Service(
      'Pharmacy',
      Icons.medication_liquid_rounded,
      AppColors.medicineGrad,
      AppRoutes.pharmacy,
      null,
      'Order medicines to be delivered to your doorstep',
      'Order Now',
    ),
    const _Service(
      'Pregnancy',
      Icons.pregnant_woman_rounded,
      AppColors.pregnancyGrad,
      AppRoutes.pregnancy,
      'NEW',
      'Track your pregnancy journey week by week',
      'Track Now',
    ),
    const _Service(
      'Diagnostics',
      Icons.science_rounded,
      AppColors.diagnosticGrad,
      AppRoutes.diagnostics,
      null,
      'X-Ray, MRI, CT, ECG & imaging scans',
      'Book Test',
    ),
    const _Service(
      'Care Assist',
      Icons.support_agent_rounded,
      AppColors.careAssistGrad,
      AppRoutes.careAssistant,
      null,
      'Health assistant at your service',
      'Try Now',
    ),
    const _Service(
      'Ambulance',
      Icons.local_shipping_rounded,
      AppColors.ambulanceGrad,
      AppRoutes.ambulance,
      null,
      'Emergency ambulance at your location',
      'Call Now',
    ),
    const _Service(
      'Physiotherapy',
      Icons.fitness_center_rounded,
      AppColors.physioGrad,
      AppRoutes.physio,
      null,
      'Physiotherapy & rehabilitation',
      'Book Now',
    ),
    const _Service(
      'Diet & Dietician',
      Icons.restaurant_rounded,
      AppColors.nutritionGrad,
      AppRoutes.nutrition,
      null,
      'Personalised diet plans from dieticians',
      'Get Plan',
    ),
    const _Service(
      'Therapy and Counselling',
      Icons.psychology_rounded,
      AppColors.counselGrad,
      AppRoutes.counselling,
      null,
      'Mental health support & therapy sessions',
      'Book Now',
    ),
    const _Service(
      'Equipment',
      Icons.medical_services_rounded,
      AppColors.equipmentGrad,
      AppRoutes.equipment,
      null,
      'Rent or buy medical equipment online',
      'Browse',
    ),
    const _Service(
      'Nurses',
      Icons.elderly_rounded,
      AppColors.caregiverGrad,
      AppRoutes.caregivers,
      null,
      'Trained attendants & nurse support',
      'Hire Now',
    ),
    const _Service(
      'Nearby Hospitals',
      Icons.local_hospital_rounded,
      AppColors.hospitalGrad,
      AppRoutes.hospitals,
      null,
      'Locate nearby hospitals & pay bills with instant discounts',
      'Explore',
    ),
  ];

  int get _count => _services.length;
  int get _initialPage => (_virtualCount ~/ 2 ~/ _count) * _count;

  @override
  void initState() {
    super.initState();
    _controller = PageController(
      viewportFraction: 0.62,
      initialPage: _initialPage,
    );
    _currentPage = _initialPage.toDouble();
    _controller.addListener(() {
      if (mounted)
        setState(() => _currentPage = _controller.page ?? _currentPage);
    });
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final activeReal = _currentPage.round() % _count;
    return Column(
      children: [
        SizedBox(
          height: 192,
          child: PageView.builder(
            controller: _controller,
            itemCount: _virtualCount,
            itemBuilder: (_, i) {
              final realIndex = i % _count;
              final dist = (_currentPage - i).abs().clamp(0.0, 1.0);
              final scale = 0.82 + 0.18 * (1 - dist);
              final isCenter = dist < 0.5;
              return Transform.scale(
                scale: scale,
                child: Padding(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 6,
                    vertical: 4,
                  ),
                  child: _ServiceCarouselCard(
                    service: _services[realIndex],
                    isCenter: isCenter,
                  ),
                ),
              );
            },
          ),
        ),
        const SizedBox(height: 10),
        Row(
          mainAxisAlignment: MainAxisAlignment.center,
          children: List.generate(_count, (i) {
            final active = activeReal == i;
            return AnimatedContainer(
              duration: const Duration(milliseconds: 200),
              margin: const EdgeInsets.symmetric(horizontal: 3),
              width: active ? 18 : 5,
              height: 5,
              decoration: BoxDecoration(
                color: active
                    ? AppColors.primary
                    : AppColors.primary.withValues(alpha: 0.2),
                borderRadius: BorderRadius.circular(3),
              ),
            );
          }),
        ),
      ],
    );
  }
}

class _Service {
  final String label;
  final IconData icon;
  final LinearGradient gradient;
  final String route;
  final String? badge;
  final String description;
  final String buttonLabel;
  const _Service(
    this.label,
    this.icon,
    this.gradient,
    this.route,
    this.badge,
    this.description,
    this.buttonLabel,
  );
}

class _ServiceCarouselCard extends StatelessWidget {
  final _Service service;
  final bool isCenter;
  const _ServiceCarouselCard({required this.service, required this.isCenter});

  @override
  Widget build(BuildContext context) {
    final baseColor = service.gradient.colors.first;

    return GestureDetector(
      onTap: () => context.push(service.route),
      child: AnimatedContainer(
        duration: const Duration(milliseconds: 300),
        curve: Curves.easeOutCubic,
        decoration: BoxDecoration(
          gradient: service.gradient,
          borderRadius: BorderRadius.circular(24),
          boxShadow: isCenter
              ? [
                  BoxShadow(
                    color: baseColor.withValues(alpha: 0.5),
                    blurRadius: 24,
                    offset: const Offset(0, 10),
                  ),
                ]
              : [],
        ),
        child: ClipRRect(
          borderRadius: BorderRadius.circular(24),
          child: Stack(
            children: [
              // Decorative ECG-like line for Emergency
              if (service.label == 'Emergency')
                Positioned(
                  bottom: 50,
                  left: 0,
                  right: 0,
                  child: CustomPaint(
                    size: const Size(double.infinity, 30),
                    painter: _EcgLinePainter(),
                  ),
                ),
              Positioned(
                top: -20,
                right: -20,
                child: Container(
                  width: 90,
                  height: 90,
                  decoration: BoxDecoration(
                    color: Colors.white.withValues(alpha: 0.08),
                    shape: BoxShape.circle,
                  ),
                ),
              ),
              Padding(
                padding: const EdgeInsets.all(14),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        AnimatedContainer(
                          duration: const Duration(milliseconds: 300),
                          width: isCenter ? 44 : 34,
                          height: isCenter ? 44 : 34,
                          decoration: BoxDecoration(
                            color: Colors.white.withValues(alpha: 0.22),
                            borderRadius: BorderRadius.circular(12),
                          ),
                          child: Icon(
                            service.icon,
                            color: Colors.white,
                            size: isCenter ? 24 : 18,
                          ),
                        ),
                        const Spacer(),
                        if (service.badge != null)
                          Container(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 6,
                              vertical: 2,
                            ),
                            decoration: BoxDecoration(
                              color: Colors.white.withValues(alpha: 0.28),
                              borderRadius: BorderRadius.circular(6),
                            ),
                            child: Text(
                              service.badge!,
                              style: const TextStyle(
                                fontFamily: 'Poppins',
                                fontSize: 8,
                                fontWeight: FontWeight.w800,
                                color: Colors.white,
                              ),
                            ),
                          ),
                      ],
                    ),
                    const Spacer(),
                    Text(
                      service.label,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        fontFamily: 'Poppins',
                        fontSize: isCenter ? 16 : 12,
                        fontWeight: FontWeight.w800,
                        color: Colors.white,
                        height: 1.2,
                      ),
                    ),
                    if (isCenter) ...[
                      const SizedBox(height: 3),
                      Text(
                        service.description,
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: const TextStyle(
                          fontFamily: 'Poppins',
                          fontSize: 10,
                          color: Colors.white70,
                          height: 1.3,
                        ),
                      ),
                      const SizedBox(height: 10),
                      Align(
                        alignment: Alignment.centerRight,
                        child: Container(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 12,
                            vertical: 6,
                          ),
                          decoration: BoxDecoration(
                            color: Colors.white,
                            borderRadius: BorderRadius.circular(16),
                            boxShadow: [
                              BoxShadow(
                                color: Colors.black.withValues(alpha: 0.15),
                                blurRadius: 6,
                                offset: const Offset(0, 2),
                              ),
                            ],
                          ),
                          child: Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              if (service.label == 'Emergency' ||
                                  service.label == 'Ambulance')
                                Padding(
                                  padding: const EdgeInsets.only(right: 4),
                                  child: Icon(
                                    Icons.phone_rounded,
                                    size: 10,
                                    color: baseColor,
                                  ),
                                ),
                              Text(
                                service.buttonLabel,
                                style: TextStyle(
                                  fontFamily: 'Poppins',
                                  fontSize: 11,
                                  fontWeight: FontWeight.w700,
                                  color: baseColor,
                                ),
                              ),
                            ],
                          ),
                        ),
                      ),
                    ],
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

// Simple ECG line painter for Emergency card
class _EcgLinePainter extends CustomPainter {
  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()
      ..color = Colors.white.withValues(alpha: 0.15)
      ..strokeWidth = 1.5
      ..style = PaintingStyle.stroke;
    final path = Path();
    final w = size.width;
    final h = size.height;
    path.moveTo(0, h / 2);
    path.lineTo(w * 0.2, h / 2);
    path.lineTo(w * 0.28, h * 0.1);
    path.lineTo(w * 0.35, h * 0.9);
    path.lineTo(w * 0.42, h * 0.1);
    path.lineTo(w * 0.48, h / 2);
    path.lineTo(w, h / 2);
    canvas.drawPath(path, paint);
  }

  @override
  bool shouldRepaint(covariant CustomPainter oldDelegate) => false;
}

// ═══════════════════════════════════════════════════════════
// UpcomingAppointmentCard
// ═══════════════════════════════════════════════════════════
class UpcomingAppointmentCard extends StatelessWidget {
  const UpcomingAppointmentCard({super.key});

  // Parses both ISO 'yyyy-MM-dd' and display 'EEE, d MMM yyyy' formats.
  DateTime? _parseDate(String dateStr) {
    if (dateStr.isEmpty) return null;
    // Try ISO first (fast path, most appointments)
    try {
      return DateTime.parse(dateStr);
    } catch (_) {}
    // Fallback: display format stored by older consultation booking
    final formats = [
      DateFormat('EEE, d MMM yyyy'),
      DateFormat('EEE, dd MMM yyyy'),
      DateFormat('d MMM yyyy'),
    ];
    for (final fmt in formats) {
      try {
        return fmt.parse(dateStr);
      } catch (_) {}
    }
    return null;
  }

  String _formatDate(String dateStr) {
    final d = _parseDate(dateStr);
    if (d == null) return dateStr;
    final today = DateTime.now();
    final tomorrow = today.add(const Duration(days: 1));
    if (d.year == today.year && d.month == today.month && d.day == today.day) {
      return 'Today';
    } else if (d.year == tomorrow.year &&
        d.month == tomorrow.month &&
        d.day == tomorrow.day) {
      return 'Tomorrow';
    }
    return DateFormat('d MMM yyyy').format(d);
  }

  DateTime? _parseAppointmentDateTime(String dateStr, String timeStr) {
    final date = _parseDate(dateStr);
    if (date == null) return null;
    if (timeStr.isEmpty) return date;
    // Handle "HH:MM AM/PM" or "HH:MM" formats
    final cleaned = timeStr.trim().toUpperCase();
    final isPm = cleaned.endsWith('PM');
    final isAm = cleaned.endsWith('AM');
    final timePart = cleaned.replaceAll('AM', '').replaceAll('PM', '').trim();
    final parts = timePart.split(':');
    int hour = int.tryParse(parts[0]) ?? 0;
    final minute = parts.length > 1 ? (int.tryParse(parts[1]) ?? 0) : 0;
    if (isPm && hour != 12) hour += 12;
    if (isAm && hour == 12) hour = 0;
    return DateTime(date.year, date.month, date.day, hour, minute);
  }

  @override
  Widget build(BuildContext context) {
    final uid = FirebaseAuth.instance.currentUser?.uid;

    if (uid == null) {
      return _buildEmpty(context);
    }

    return StreamBuilder<QuerySnapshot<Map<String, dynamic>>>(
      stream: FirebaseFirestore.instance
          .collection('appointments')
          .where('patientId', isEqualTo: uid)
          .where('status', isEqualTo: 'booked')
          .orderBy('createdAt', descending: true)
          .limit(30)
          .snapshots(),
      builder: (context, snap) {
        if (snap.connectionState == ConnectionState.waiting) {
          return _buildSkeleton(context);
        }

        final today = DateTime.now();
        final todayStart = DateTime(today.year, today.month, today.day);

        // Keep only booked appointments whose date is today or in the future.
        // We intentionally match the Appointments screen behaviour: date-only
        // comparison so today's appointments stay visible all day regardless
        // of whether their scheduled time has already passed.
        final docs = (snap.data?.docs ?? []).where((d) {
          final data = d.data();
          if (data['status'] != 'booked') return false;
          final dateStr = data['date'] as String? ?? '';
          if (dateStr.isEmpty) return false;
          final parsed = _parseDate(dateStr);
          if (parsed == null) return false;
          final apptDate = DateTime(parsed.year, parsed.month, parsed.day);
          return !apptDate.isBefore(todayStart);
        }).toList();

        if (docs.isEmpty) {
          return _buildEmpty(context);
        }

        // Sort ascending by datetime, pick the nearest upcoming one
        docs.sort((a, b) {
          final aData = a.data();
          final bData = b.data();
          final aDt =
              _parseAppointmentDateTime(
                aData['date'] as String? ?? '',
                aData['time'] as String? ?? '',
              ) ??
              DateTime(9999);
          final bDt =
              _parseAppointmentDateTime(
                bData['date'] as String? ?? '',
                bData['time'] as String? ?? '',
              ) ??
              DateTime(9999);
          return aDt.compareTo(bDt);
        });

        final data = docs.first.data();
        final doctorName = data['doctorName'] as String? ?? 'Doctor';
        final specialty = data['doctorSpecialty'] as String? ?? '';
        final dateStr = data['date'] as String? ?? '';
        final time = data['time'] as String? ?? '';
        final type = data['consultationType'] as String? ?? 'Video';
        final displayDate = _formatDate(dateStr);
        final isVideo = type == 'Video';

        return _buildCard(
          context,
          doctorName: doctorName,
          specialty: specialty,
          displayDate: displayDate,
          time: time,
          isVideo: isVideo,
        );
      },
    );
  }

  Widget _buildCard(
    BuildContext context, {
    required String doctorName,
    required String specialty,
    required String displayDate,
    required String time,
    required bool isVideo,
  }) {
    return Container(
      margin: const EdgeInsets.symmetric(horizontal: 20),
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: Theme.of(context).colorScheme.surface,
        borderRadius: BorderRadius.circular(20),
        border: Border.all(
          color: Theme.of(
            context,
          ).colorScheme.outlineVariant.withValues(alpha: 0.4),
        ),
        boxShadow: [
          BoxShadow(
            color: AppColors.primary.withValues(alpha: 0.08),
            blurRadius: 20,
            offset: const Offset(0, 6),
          ),
          BoxShadow(
            color: Colors.black.withValues(alpha: 0.05),
            blurRadius: 8,
            offset: const Offset(0, 2),
          ),
        ],
      ),
      child: Row(
        children: [
          // Doctor avatar
          Container(
            padding: const EdgeInsets.all(2),
            decoration: BoxDecoration(
              gradient: AppColors.primaryGradient,
              borderRadius: BorderRadius.circular(18),
            ),
            child: Container(
              width: 64,
              height: 64,
              decoration: BoxDecoration(
                gradient: const LinearGradient(
                  colors: [Color(0xFFF8BBD0), Color(0xFFE1BEE7)],
                ),
                borderRadius: BorderRadius.circular(16),
              ),
              child: const Icon(
                Icons.person_rounded,
                color: AppColors.primary,
                size: 34,
              ),
            ),
          ),
          const SizedBox(width: 14),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(doctorName, style: AppTextStyles.labelLarge),
                if (specialty.isNotEmpty) ...[
                  const SizedBox(height: 2),
                  Text(specialty, style: AppTextStyles.bodySmall),
                ],
                const SizedBox(height: 8),
                Wrap(
                  spacing: 8,
                  runSpacing: 6,
                  children: [
                    _InfoChip(
                      icon: Icons.calendar_today_outlined,
                      label: displayDate,
                      color: AppColors.primary,
                    ),
                    if (time.isNotEmpty)
                      _InfoChip(
                        icon: Icons.access_time_rounded,
                        label: time,
                        color: AppColors.secondary,
                      ),
                  ],
                ),
              ],
            ),
          ),
          const SizedBox(width: 12),
          // Action button
          GestureDetector(
            onTap: () => context.push(
              isVideo ? AppRoutes.consultation : AppRoutes.appointment,
            ),
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
              decoration: BoxDecoration(
                gradient: AppColors.primaryGradient,
                borderRadius: BorderRadius.circular(14),
                boxShadow: [
                  BoxShadow(
                    color: AppColors.primary.withValues(alpha: 0.35),
                    blurRadius: 12,
                    offset: const Offset(0, 4),
                  ),
                ],
              ),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(
                    isVideo
                        ? Icons.videocam_rounded
                        : Icons.arrow_forward_ios_rounded,
                    color: Colors.white,
                    size: 16,
                  ),
                  const SizedBox(width: 5),
                  Text(
                    isVideo ? 'Join' : 'View',
                    style: const TextStyle(
                      fontFamily: 'Poppins',
                      fontSize: 12,
                      fontWeight: FontWeight.w700,
                      color: Colors.white,
                    ),
                  ),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildEmpty(BuildContext context) {
    return GestureDetector(
      onTap: () => context.push(AppRoutes.doctors),
      child: Container(
        margin: const EdgeInsets.symmetric(horizontal: 20),
        padding: const EdgeInsets.symmetric(vertical: 24, horizontal: 20),
        decoration: BoxDecoration(
          color: Theme.of(context).colorScheme.surface,
          borderRadius: BorderRadius.circular(20),
          border: Border.all(color: AppColors.primary.withValues(alpha: 0.15)),
          boxShadow: [
            BoxShadow(
              color: Colors.black.withValues(alpha: 0.04),
              blurRadius: 12,
              offset: const Offset(0, 4),
            ),
          ],
        ),
        child: Row(
          children: [
            Container(
              width: 52,
              height: 52,
              decoration: BoxDecoration(
                color: AppColors.primary.withValues(alpha: 0.1),
                borderRadius: BorderRadius.circular(14),
              ),
              child: const Icon(
                Icons.calendar_today_outlined,
                color: AppColors.primary,
                size: 26,
              ),
            ),
            const SizedBox(width: 14),
            const Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    'No Upcoming Appointments',
                    style: AppTextStyles.labelLarge,
                  ),
                  SizedBox(height: 4),
                  Text(
                    'Book a consultation with a doctor',
                    style: AppTextStyles.bodySmall,
                  ),
                ],
              ),
            ),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
              decoration: BoxDecoration(
                gradient: AppColors.primaryGradient,
                borderRadius: BorderRadius.circular(12),
              ),
              child: const Text(
                'Book',
                style: TextStyle(
                  fontFamily: 'Poppins',
                  fontSize: 12,
                  fontWeight: FontWeight.w700,
                  color: Colors.white,
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildSkeleton(BuildContext context) {
    return Container(
      margin: const EdgeInsets.symmetric(horizontal: 20),
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: Theme.of(context).colorScheme.surface,
        borderRadius: BorderRadius.circular(20),
        border: Border.all(
          color: Theme.of(
            context,
          ).colorScheme.outlineVariant.withValues(alpha: 0.4),
        ),
      ),
      child: Row(
        children: [
          Container(
            width: 68,
            height: 68,
            decoration: BoxDecoration(
              color: AppColors.primary.withValues(alpha: 0.08),
              borderRadius: BorderRadius.circular(18),
            ),
          ),
          const SizedBox(width: 14),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Container(
                  height: 14,
                  width: 120,
                  decoration: BoxDecoration(
                    color: Colors.grey.shade200,
                    borderRadius: BorderRadius.circular(6),
                  ),
                ),
                const SizedBox(height: 8),
                Container(
                  height: 11,
                  width: 90,
                  decoration: BoxDecoration(
                    color: Colors.grey.shade200,
                    borderRadius: BorderRadius.circular(6),
                  ),
                ),
                const SizedBox(height: 10),
                Container(
                  height: 24,
                  width: 150,
                  decoration: BoxDecoration(
                    color: Colors.grey.shade200,
                    borderRadius: BorderRadius.circular(8),
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _InfoChip extends StatelessWidget {
  final IconData icon;
  final String label;
  final Color color;
  const _InfoChip({
    required this.icon,
    required this.label,
    required this.color,
  });

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.1),
        borderRadius: BorderRadius.circular(8),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, size: 11, color: color),
          const SizedBox(width: 4),
          Flexible(
            child: Text(
              label,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: AppTextStyles.caption.copyWith(
                color: color,
                fontWeight: FontWeight.w700,
                fontSize: 10,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

// ═══════════════════════════════════════════════════════════
// HealthTipCard — Wide Story Cards
// ═══════════════════════════════════════════════════════════
class _HealthTip {
  final String category;
  final String title;
  final String sub;
  final IconData icon;
  final List<Color> gradient;

  const _HealthTip({
    required this.category,
    required this.title,
    required this.sub,
    required this.icon,
    required this.gradient,
  });

  // Maps an admin-posted health_articles doc (same collection that powers
  // the /education screen) onto this carousel's display shape, so the
  // home teaser stays in sync with whatever the admin dashboard publishes.
  factory _HealthTip.fromArticle(HealthArticle a) => _HealthTip(
    category: a.category,
    title: a.title,
    sub: a.summary,
    icon: _iconForHealthCategory(a.category),
    gradient: AppColors.primaryGradient.colors,
  );
}

IconData _iconForHealthCategory(String category) {
  switch (category) {
    case 'Heart Health':
      return Icons.favorite_rounded;
    case 'Diabetes':
      return Icons.bloodtype_rounded;
    case 'Pregnancy':
      return Icons.pregnant_woman_rounded;
    case 'Nutrition':
      return Icons.restaurant_rounded;
    case 'Mental Health':
      return Icons.psychology_rounded;
    case 'Fitness':
      return Icons.fitness_center_rounded;
    default:
      return Icons.article_rounded;
  }
}

// Shown until the first live health_articles snapshot arrives (or if the
// admin hasn't published any yet) so the home screen is never blank.
const _kHealthTips = [
  _HealthTip(
    category: 'Hydration',
    title: 'Stay Hydrated',
    sub: 'Drink 8 glasses daily to keep your body at peak performance.',
    icon: Icons.water_drop_rounded,
    gradient: [Color(0xFF522546), Color(0xFF633058)],
  ),
  _HealthTip(
    category: 'Fitness',
    title: 'Exercise Daily',
    sub: '30 minutes of movement boosts immunity and lifts your mood.',
    icon: Icons.directions_run_rounded,
    gradient: [Color(0xFF522546), Color(0xFF633058)],
  ),
  _HealthTip(
    category: 'Sleep',
    title: 'Sleep Well',
    sub: '7–8 hours of quality sleep restores and repairs your body.',
    icon: Icons.bedtime_rounded,
    gradient: [Color(0xFF522546), Color(0xFF633058)],
  ),
  _HealthTip(
    category: 'Nutrition',
    title: 'Eat Healthy',
    sub: 'Fresh fruits and veggies fuel your energy all day long.',
    icon: Icons.eco_rounded,
    gradient: [Color(0xFF522546), Color(0xFF633058)],
  ),
  _HealthTip(
    category: 'Mindfulness',
    title: 'Manage Stress',
    sub: '10 minutes of meditation a day reduces cortisol significantly.',
    icon: Icons.self_improvement_rounded,
    gradient: [Color(0xFF522546), Color(0xFF633058)],
  ),
  _HealthTip(
    category: 'Prevention',
    title: 'Regular Checkup',
    sub: 'Annual health screenings catch problems before they start.',
    icon: Icons.health_and_safety_rounded,
    gradient: [Color(0xFF522546), Color(0xFF633058)],
  ),
];

class HealthTipCard extends StatefulWidget {
  const HealthTipCard({super.key});

  @override
  State<HealthTipCard> createState() => _HealthTipCardState();
}

class _HealthTipCardState extends State<HealthTipCard> {
  final PageController _pageController = PageController(viewportFraction: 0.88);
  int _currentPage = 0;
  List<_HealthTip> _tips = _kHealthTips;
  StreamSubscription<List<HealthArticle>>? _articlesSub;

  @override
  void initState() {
    super.initState();
    _pageController.addListener(() {
      final page = _pageController.page?.round() ?? 0;
      if (page != _currentPage) setState(() => _currentPage = page);
    });
    // Same health_articles collection the admin dashboard's Health Articles
    // tab and the /education screen use — whatever the admin publishes/
    // features there shows up here live. Featured articles take priority;
    // if none are featured yet, fall back to all enabled ones; if the
    // collection is empty, keep the static defaults so this never goes blank.
    _articlesSub = HealthArticleService.stream().listen((articles) {
      if (!mounted || articles.isEmpty) return;
      final featured = articles.where((a) => a.isFeatured).toList();
      final source = featured.isNotEmpty ? featured : articles;
      setState(() {
        _tips = source.map(_HealthTip.fromArticle).toList();
        _currentPage = 0;
      });
      if (_pageController.hasClients) _pageController.jumpToPage(0);
    }, onError: (_) {});
  }

  @override
  void dispose() {
    _pageController.dispose();
    _articlesSub?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final tips = _tips;
    final activeIndex = _currentPage.clamp(0, tips.length - 1);
    return Column(
      children: [
        SizedBox(
          height: 136,
          child: PageView.builder(
            controller: _pageController,
            itemCount: tips.length,
            padEnds: false,
            physics: const BouncingScrollPhysics(),
            itemBuilder: (context, index) {
              final tip = tips[index];
              return Padding(
                padding: EdgeInsets.only(
                  left: index == 0 ? 20 : 6,
                  right: index == tips.length - 1 ? 20 : 6,
                ),
                child: _StoryTipCard(tip: tip),
              );
            },
          ),
        ),
        const SizedBox(height: 10),
        Row(
          mainAxisAlignment: MainAxisAlignment.center,
          children: List.generate(tips.length, (i) {
            final isActive = i == activeIndex;
            return AnimatedContainer(
              duration: const Duration(milliseconds: 280),
              curve: Curves.easeOut,
              width: isActive ? 20 : 6,
              height: 6,
              margin: const EdgeInsets.symmetric(horizontal: 3),
              decoration: BoxDecoration(
                color: isActive
                    ? tips[activeIndex].gradient.first
                    : const Color(0xFFCFD8DC),
                borderRadius: BorderRadius.circular(3),
              ),
            );
          }),
        ),
      ],
    );
  }
}

class _StoryTipCard extends StatelessWidget {
  final _HealthTip tip;
  const _StoryTipCard({required this.tip});

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTap: () => context.push(AppRoutes.education),
      child: Container(
        decoration: BoxDecoration(
          gradient: LinearGradient(
            colors: tip.gradient,
            begin: Alignment.topLeft,
            end: Alignment.bottomRight,
          ),
          borderRadius: BorderRadius.circular(22),
          boxShadow: [
            BoxShadow(
              color: tip.gradient.first.withValues(alpha: 0.35),
              blurRadius: 16,
              offset: const Offset(0, 6),
            ),
          ],
        ),
        child: Stack(
          children: [
            // decorative blob top-right
            Positioned(
              top: -28,
              right: -28,
              child: Container(
                width: 110,
                height: 110,
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  color: Colors.white.withValues(alpha: 0.12),
                ),
              ),
            ),
            Positioned(
              bottom: -18,
              right: 50,
              child: Container(
                width: 60,
                height: 60,
                decoration: BoxDecoration(
                  shape: BoxShape.circle,
                  color: Colors.white.withValues(alpha: 0.08),
                ),
              ),
            ),
            // content
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 18),
              child: Row(
                children: [
                  // icon container
                  Container(
                    width: 68,
                    height: 68,
                    decoration: BoxDecoration(
                      color: Colors.white.withValues(alpha: 0.22),
                      borderRadius: BorderRadius.circular(20),
                      border: Border.all(
                        color: Colors.white.withValues(alpha: 0.35),
                        width: 1.5,
                      ),
                    ),
                    child: Icon(tip.icon, color: Colors.white, size: 32),
                  ),
                  const SizedBox(width: 16),
                  // text
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      mainAxisAlignment: MainAxisAlignment.center,
                      children: [
                        Container(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 9,
                            vertical: 3,
                          ),
                          decoration: BoxDecoration(
                            color: Colors.white.withValues(alpha: 0.22),
                            borderRadius: BorderRadius.circular(20),
                          ),
                          child: Text(
                            tip.category.toUpperCase(),
                            style: const TextStyle(
                              fontFamily: 'Poppins',
                              fontSize: 9,
                              fontWeight: FontWeight.w700,
                              color: Colors.white,
                              letterSpacing: 0.8,
                            ),
                          ),
                        ),
                        const SizedBox(height: 7),
                        Text(
                          tip.title,
                          style: const TextStyle(
                            fontFamily: 'Poppins',
                            fontSize: 16,
                            fontWeight: FontWeight.w800,
                            color: Colors.white,
                            height: 1.1,
                          ),
                        ),
                        const SizedBox(height: 5),
                        Text(
                          tip.sub,
                          style: TextStyle(
                            fontFamily: 'Poppins',
                            fontSize: 11,
                            color: Colors.white.withValues(alpha: 0.88),
                            height: 1.4,
                          ),
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}
