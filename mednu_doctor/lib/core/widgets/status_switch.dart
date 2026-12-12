import 'package:flutter/material.dart';
import 'package:mednu_doctor/core/constants/app_colors.dart';

/// A switch that always states its own state. The bare [Switch] relies on
/// colour alone, which was easy to misread in profile/onboarding/settings
/// rows. This adds a bold "ON" (green) / "OFF" (grey) label next to the
/// switch; the switch itself follows the app-wide switch theme.
class StatusSwitch extends StatelessWidget {
  final bool value;
  final ValueChanged<bool>? onChanged;
  const StatusSwitch({super.key, required this.value, required this.onChanged});

  @override
  Widget build(BuildContext context) {
    final color = value ? AppColors.success : AppColors.textHint;
    return Semantics(
      toggled: value,
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          SizedBox(
            width: 30,
            child: Text(
              value ? 'ON' : 'OFF',
              textAlign: TextAlign.end,
              style: TextStyle(
                  color: color,
                  fontSize: 11,
                  fontWeight: FontWeight.w800,
                  letterSpacing: 0.5),
            ),
          ),
          const SizedBox(width: 4),
          Switch(
            value: value,
            onChanged: onChanged,
            materialTapTargetSize: MaterialTapTargetSize.padded,
          ),
        ],
      ),
    );
  }
}

/// Drop-in replacement for [SwitchListTile]: same title/subtitle/value/
/// onChanged, but the whole row is tappable and shows an ON/OFF label.
class LabeledSwitchTile extends StatelessWidget {
  final Widget title;
  final Widget? subtitle;
  final bool value;
  final ValueChanged<bool>? onChanged;
  final EdgeInsetsGeometry? contentPadding;
  const LabeledSwitchTile({
    super.key,
    required this.title,
    this.subtitle,
    required this.value,
    required this.onChanged,
    this.contentPadding,
  });

  @override
  Widget build(BuildContext context) {
    return ListTile(
      contentPadding: contentPadding,
      title: title,
      subtitle: subtitle,
      trailing: StatusSwitch(value: value, onChanged: onChanged),
      onTap: onChanged == null ? null : () => onChanged!(!value),
    );
  }
}
