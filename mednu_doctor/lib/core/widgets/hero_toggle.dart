import 'package:flutter/material.dart';

/// Duty / availability switch for the coloured hero cards on every partner
/// dashboard. The old white-on-white38 switch was nearly invisible on the green
/// and grey gradients; this one reads at a glance:
///   ON  = solid white track, coloured thumb with a check, label "ON"
///   OFF = dark translucent track, white outline, white thumb, label "OFF"
/// A plain [Switch] (not `.adaptive`) so iOS and Android look identical.
class HeroToggle extends StatelessWidget {
  final bool value;
  final ValueChanged<bool>? onChanged;

  /// Colour of the thumb/check when ON (should match the card's gradient).
  final Color onColor;

  const HeroToggle({
    super.key,
    required this.value,
    required this.onChanged,
    this.onColor = const Color(0xFF2E7D32),
  });

  @override
  Widget build(BuildContext context) {
    final disabled = onChanged == null;
    return Semantics(
      toggled: value,
      label: value ? 'On duty' : 'Off duty',
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Opacity(
            opacity: disabled ? 0.5 : 1,
            child: Switch(
              value: value,
              onChanged: onChanged,
              materialTapTargetSize: MaterialTapTargetSize.padded,
              thumbColor: WidgetStateProperty.resolveWith(
                  (s) => s.contains(WidgetState.selected) ? onColor : Colors.white),
              trackColor: WidgetStateProperty.resolveWith((s) =>
                  s.contains(WidgetState.selected)
                      ? Colors.white
                      : Colors.black.withValues(alpha: 0.25)),
              trackOutlineColor: WidgetStateProperty.all(Colors.white),
              trackOutlineWidth: WidgetStateProperty.all(2),
              thumbIcon: WidgetStateProperty.resolveWith((s) =>
                  s.contains(WidgetState.selected)
                      ? const Icon(Icons.check_rounded, color: Colors.white, size: 18)
                      : null),
            ),
          ),
          Text(
            value ? 'ON' : 'OFF',
            style: const TextStyle(
                color: Colors.white,
                fontSize: 11,
                fontWeight: FontWeight.w800,
                letterSpacing: 0.8),
          ),
        ],
      ),
    );
  }
}
