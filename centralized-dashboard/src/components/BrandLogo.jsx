import React from 'react';

export default function BrandLogo({
  size = 48,
  className = "",
  sidebar = false,
  collapsed = false
}) {
  return (
    <div
      className={`brand-logo-wrapper ${className}`}
      style={{
        width: sidebar
          ? (collapsed ? 36 : 180)
          : size * 3,
        height: size,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        position: 'relative',
        overflow: 'hidden',
        flexShrink: 0
      }}
    >
      <img
        src={collapsed ? '/niteops-icon.png' : '/niteops-logo-trimmed.png'}
        alt="NiteOps Logo"
        style={{
          width: '100%',
          height: '100%',
          objectFit: 'contain',
          display: 'block',
          filter: 'drop-shadow(0 1px 2px rgba(31, 41, 55, 0.35))'
        }}
      />
    </div>
  );
}